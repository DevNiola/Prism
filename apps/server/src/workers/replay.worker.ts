import { Worker, type Job } from "bullmq";
import { config } from "../config";
import { explainError } from "../ai";
import { logger } from "../logger";
import {
  replayQueueActiveByClass,
  replayQueueDepthByClass,
  replayQueueStarvationPromotionsTotal,
  replayQueueWaitSeconds,
} from "../metrics";
import {
  FairSlotCoordinator,
  REPLAY_LANE_QUEUE_NAMES,
  REPLAY_LOCK_DURATION_MS,
  REPLAY_PRIORITY_CLASSES,
  normalizePriorityClass,
  replayLaneQueues,
  replaySchedulerConfig,
  type ReplayJobData,
  type ReplayPriorityClass,
} from "./queue";

let completedCount = 0;

/**
 * Shared weighted fair slot coordinator across all priority lanes.
 * Enforces global concurrency, priority-first weighted fair scheduling,
 * starvation prevention, and per-class Prometheus wait/depth metrics.
 */
export const fairCoordinator = new FairSlotCoordinator(replaySchedulerConfig, {
  onDepthChange(priorityClass, depth) {
    replayQueueDepthByClass.set({ priority_class: priorityClass }, depth);
  },
  onActiveChange(priorityClass, active) {
    replayQueueActiveByClass.set({ priority_class: priorityClass }, active);
  },
  onDequeue(priorityClass, waitTimeMs, promotedForStarvation) {
    replayQueueWaitSeconds.observe(
      { priority_class: priorityClass },
      waitTimeMs / 1000,
    );
    if (promotedForStarvation) {
      replayQueueStarvationPromotionsTotal.inc({
        priority_class: priorityClass,
      });
    }
  },
});

/**
 * Executes a single replay job and optionally generates an AI explanation.
 */
export async function processReplayJob(job: Job<ReplayJobData>) {
  const requestId = job.data.requestId;
  const priorityClass = normalizePriorityClass(job.data.priorityClass);

  logger.info(`Processing replay job ${job.id}: ${job.data.txHash}`, {
    job_id: job.id,
    tx_hash: job.data.txHash,
    request_id: requestId,
    priority_class: priorityClass,
  });

  const result: { report: unknown; explanation: unknown } = {
    report: job.data.report ?? null,
    explanation: null,
  };

  // After replay produces a diagnostic report, optionally generate an
  // AI explanation.  `job.data.report` is populated by the replay engine
  // once the trace is complete.
  if (job.data.report && config.ai.apiKey) {
    try {
      const explanation = await explainError(
        JSON.stringify(job.data.report),
        job.data.txHash,
        job.data.network || "mainnet",
      );
      logger.info(
        `AI explanation generated for job ${job.id} (${explanation.tokens_used} tokens, cached=${explanation.cached})`,
        {
          job_id: job.id,
          request_id: requestId,
          priority_class: priorityClass,
          tokens_used: explanation.tokens_used,
          cached: explanation.cached,
        },
      );
      result.explanation = explanation;
    } catch (err) {
      // AI failure is non-fatal — the replay result is still valid
      logger.warn(`AI explanation failed for job ${job.id}`, {
        job_id: job.id,
        request_id: requestId,
        priority_class: priorityClass,
        error: String(err),
      });
      return { report: job.data.report, explanation: null };
    }
  }

  completedCount++;
  return result;
}

function createLaneWorker(priorityClass: ReplayPriorityClass) {
  return new Worker<ReplayJobData>(
    REPLAY_LANE_QUEUE_NAMES[priorityClass],
    async (job) => {
      const enqueuedAt =
        typeof job.data.enqueuedAt === "number"
          ? job.data.enqueuedAt
          : job.timestamp || Date.now();

      return fairCoordinator.run(
        priorityClass,
        async () => processReplayJob(job),
        enqueuedAt,
      );
    },
    {
      connection: { url: config.redisUrl },
      concurrency: replaySchedulerConfig.concurrency,
      lockDuration: REPLAY_LOCK_DURATION_MS,
    },
  );
}

/** Priority lane workers (interactive, batch, maintenance). */
export const laneWorkers: Record<ReplayPriorityClass, Worker<ReplayJobData>> = {
  interactive: createLaneWorker("interactive"),
  batch: createLaneWorker("batch"),
  maintenance: createLaneWorker("maintenance"),
};

/** Primary interactive worker — kept exported for backwards compatibility. */
export const worker = laneWorkers.interactive;

/**
 * Gracefully shuts down all priority lane workers:
 * - Stops accepting new jobs by pausing every priority lane queue.
 * - Drains in-flight jobs across all lanes.
 * - Logs shutdown summary (jobs completed, jobs remaining).
 * - Enforces configurable timeout (default 30s).
 */
export async function shutdownWorker(
  timeoutMs: number =
    (config as { gracefulShutdownTimeoutMs?: number })
      .gracefulShutdownTimeoutMs || 30_000,
): Promise<{ completed: number; remaining: number }> {
  console.log("Stopping worker queues and finishing in-flight jobs...");

  await Promise.all(
    REPLAY_PRIORITY_CLASSES.map(async (cls) => {
      try {
        await replayLaneQueues[cls].pause();
      } catch (err) {
        console.warn(`Failed to pause replay '${cls}' lane queue:`, err);
      }
    }),
  );

  const closePromise = Promise.all(
    REPLAY_PRIORITY_CLASSES.map((cls) => laneWorkers[cls].close()),
  );
  const timeoutPromise = new Promise<never>((_, reject) => {
    setTimeout(
      () => reject(new Error(`Worker shutdown timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });

  try {
    await Promise.race([closePromise, timeoutPromise]);
  } catch (err) {
    console.error("Worker close timed out or failed:", err);
  }

  let remaining = 0;
  for (const cls of REPLAY_PRIORITY_CLASSES) {
    try {
      const lane = replayLaneQueues[cls];
      remaining += (await lane.getWaitingCount()) + (await lane.getActiveCount());
    } catch {
      // Ignore Redis errors during shutdown reporting
    }
  }

  console.log(
    `Shutdown summary: ${completedCount} jobs completed during lifetime, ${remaining} jobs remaining across priority queues`,
  );

  return { completed: completedCount, remaining };
}

export default worker;
