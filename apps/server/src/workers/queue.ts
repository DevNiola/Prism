import { Queue, type JobsOptions } from "bullmq";
import { config } from "../config";
import {
  PRIORITY_CLASS_BULLMQ_PRIORITY,
  REPLAY_PRIORITY_CLASSES,
  loadReplaySchedulerConfig,
  normalizePriorityClass,
  type ReplayPriorityClass,
} from "./scheduler";

/**
 * Maximum replay duration before BullMQ considers a job stalled (visibility
 * timeout). Set conservatively at 5 minutes to allow long replays while still
 * recovering from wedged workers.
 */
const REPLAY_LOCK_DURATION_MS = 5 * 60 * 1_000; // 5 minutes

export const REPLAY_LANE_QUEUE_NAMES: Record<ReplayPriorityClass, string> = {
  interactive: "replay",
  batch: "replay-batch",
  maintenance: "replay-maintenance",
};

const sharedDefaultJobOptions: JobsOptions = {
  /**
   * Exponential backoff retry policy:
   *   attempt 1 → immediate
   *   attempt 2 → 2 s
   *   attempt 3 → 4 s
   * After 3 attempts the job moves to the dead-letter queue (failed set).
   */
  attempts: 3,
  backoff: {
    type: "exponential",
    delay: 2_000,
  },
  /**
   * Keep the last 100 completed and 500 failed jobs for inspection via the
   * admin routes. Failed jobs act as the dead-letter queue.
   */
  removeOnComplete: { count: 100 },
  removeOnFail: false,
};

/**
 * Primary interactive replay queue ("replay").
 * Kept exported as `replayQueue` for backwards compatibility with existing
 * callers; new priority-aware callers should use `enqueueReplayJob`.
 */
export const replayQueue = new Queue(REPLAY_LANE_QUEUE_NAMES.interactive, {
  connection: { url: config.redisUrl },
  defaultJobOptions: sharedDefaultJobOptions,
});

export const replayBatchQueue = new Queue(REPLAY_LANE_QUEUE_NAMES.batch, {
  connection: { url: config.redisUrl },
  defaultJobOptions: sharedDefaultJobOptions,
});

export const replayMaintenanceQueue = new Queue(
  REPLAY_LANE_QUEUE_NAMES.maintenance,
  {
    connection: { url: config.redisUrl },
    defaultJobOptions: sharedDefaultJobOptions,
  },
);

/** Per-priority-class BullMQ lane queues. */
export const replayLaneQueues: Record<ReplayPriorityClass, Queue> = {
  interactive: replayQueue,
  batch: replayBatchQueue,
  maintenance: replayMaintenanceQueue,
};

/**
 * Dead-letter queue — receives jobs that have exhausted all retries.
 * Jobs are added here explicitly by the worker's failed event handler.
 */
export const replayDLQ = new Queue("replay-dlq", {
  connection: { url: config.redisUrl },
  defaultJobOptions: {
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 500 },
  },
});

export const replaySchedulerConfig = loadReplaySchedulerConfig();

export interface ReplayJobData {
  txHash: string;
  network?: string;
  requestId?: string;
  report?: unknown;
  priorityClass?: ReplayPriorityClass;
  enqueuedAt?: number;
  [key: string]: unknown;
}

export interface EnqueueReplayOptions {
  priorityClass?: ReplayPriorityClass;
  jobId?: string;
}

export interface LaneQueueCounts {
  waiting: number;
  active: number;
  failed: number;
}

/**
 * Enqueues a replay job onto the lane corresponding to its priority class
 * (`interactive` > `batch` > `maintenance`), stamping `enqueuedAt` for
 * wait-time metrics and anti-starvation aging.
 */
export async function enqueueReplayJob(
  data: ReplayJobData,
  options: EnqueueReplayOptions = {},
) {
  const priorityClass = normalizePriorityClass(
    options.priorityClass ?? data.priorityClass,
  );
  const lane = replayLaneQueues[priorityClass];
  const payload: ReplayJobData = {
    ...data,
    priorityClass,
    enqueuedAt: data.enqueuedAt ?? Date.now(),
  };

  return lane.add("replay", payload, {
    priority: PRIORITY_CLASS_BULLMQ_PRIORITY[priorityClass],
    ...(options.jobId ? { jobId: options.jobId } : {}),
  });
}

/**
 * Reads live waiting, active, and failed job counts for every priority class.
 */
export async function getQueueDepthByClass(): Promise<
  Record<ReplayPriorityClass, LaneQueueCounts>
> {
  const entries = await Promise.all(
    REPLAY_PRIORITY_CLASSES.map(async (cls) => {
      const lane = replayLaneQueues[cls];
      const [waiting, active, failed] = await Promise.all([
        lane.getWaitingCount(),
        lane.getActiveCount(),
        lane.getFailedCount(),
      ]);
      return [cls, { waiting, active, failed }] as const;
    }),
  );

  return Object.fromEntries(entries) as Record<
    ReplayPriorityClass,
    LaneQueueCounts
  >;
}

export {
  REPLAY_LOCK_DURATION_MS,
  REPLAY_PRIORITY_CLASSES,
  PRIORITY_CLASS_BULLMQ_PRIORITY,
  loadReplaySchedulerConfig,
  normalizePriorityClass,
};
export {
  DEFAULT_CLASS_WEIGHTS,
  DEFAULT_STARVATION_MAX_DEFERRALS,
  DEFAULT_STARVATION_MAX_WAIT_MS,
  DEFAULT_WORKER_CONCURRENCY,
  WeightedFairScheduler,
  FairSlotCoordinator,
} from "./scheduler";
export type {
  ReplayPriorityClass,
  ReplaySchedulerConfig,
  SchedulerMetricsHook,
  DequeuedEntry,
  PriorityClassStats,
  SchedulerSnapshot,
  AcquiredSlot,
} from "./scheduler";
