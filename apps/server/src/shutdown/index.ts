/**
 * Graceful shutdown coordination for issue #673.
 *
 * Provides a central ShutdownCoordinator that:
 *   - Tracks server readiness state (ready | draining | stopped).
 *   - Coordinates SIGTERM / SIGINT handling.
 *   - Closes WebSocket connections with the normal "going away" close code (1001).
 *   - Drains / checkpoints in-flight replay jobs before stopping the worker.
 *   - Flips the health route into a "draining" state so the k8s load balancer
 *     stops routing new requests before the pod is removed.
 */
import type { WebSocketServer } from "ws";
import type { FastifyInstance } from "fastify";
import { logger } from "../logger";

// ---------------------------------------------------------------------------
// Server readiness state
// ---------------------------------------------------------------------------

export type ReadinessState = "ready" | "draining" | "stopped";

let _state: ReadinessState = "ready";

export function getReadinessState(): ReadinessState {
  return _state;
}

export function setReadinessState(state: ReadinessState): void {
  if (_state !== state) {
    logger.info(`Readiness state transition: ${_state} -> ${state}`);
    _state = state;
  }
}

// ---------------------------------------------------------------------------
// WebSocket drainer
// ---------------------------------------------------------------------------

/**
 * Close all active WebSocket connections with code 1001 (Going Away) and an
 * informative reason string, then wait for all sockets to finish closing.
 *
 * @param wss     The WebSocketServer instance to drain.
 * @param timeout Maximum ms to wait for sockets to close gracefully.
 */
export async function drainWebSocketConnections(
  wss: WebSocketServer,
  timeout: number = 5_000,
): Promise<void> {
  const clients = [...wss.clients];
  if (clients.length === 0) {
    logger.info("No active WebSocket clients to drain");
    return;
  }

  logger.info(`Draining ${clients.length} WebSocket client(s) with code 1001`, {
    client_count: clients.length,
  });

  const closePromises = clients.map(
    (ws) =>
      new Promise<void>((resolve) => {
        if (ws.readyState === ws.CLOSED || ws.readyState === ws.CLOSING) {
          resolve();
          return;
        }
        ws.once("close", () => resolve());
        // 1001 = "Going Away" – the server is shutting down.
        ws.close(1001, "Server is shutting down");
      }),
  );

  await Promise.race([
    Promise.all(closePromises),
    new Promise<void>((resolve) =>
      setTimeout(() => {
        logger.warn(
          `WebSocket drain timeout (${timeout}ms) reached; terminating remaining connections`,
        );
        for (const ws of wss.clients) {
          if (ws.readyState !== ws.CLOSED) ws.terminate();
        }
        resolve();
      }, timeout),
    ),
  ]);

  logger.info("All WebSocket connections closed");
}

// ---------------------------------------------------------------------------
// Replay progress checkpoint
// ---------------------------------------------------------------------------

/**
 * Persist the current replay progress so a restarting worker can continue
 * from where the previous one stopped.
 *
 * In practice the replay worker uses BullMQ, which persists job state in Redis
 * automatically.  This function therefore calls worker.close() with the
 * `force = false` flag (default), which waits for the current active job to
 * finish its current processing tick before closing – that is BullMQ's
 * built-in checkpoint mechanism.
 *
 * We expose a named function here so it can be called explicitly and tested.
 */
export async function checkpointReplayProgress(
  closeWorker: () => Promise<void>,
  timeoutMs: number,
): Promise<void> {
  logger.info("Checkpointing in-flight replay jobs (waiting for current tick to finish)");

  const raceResult = await Promise.race([
    closeWorker().then(() => "done" as const),
    new Promise<"timeout">((resolve) =>
      setTimeout(() => resolve("timeout"), timeoutMs),
    ),
  ]);

  if (raceResult === "timeout") {
    logger.warn(
      `Replay worker checkpoint timed out after ${timeoutMs}ms; job state is persisted in Redis`,
    );
  } else {
    logger.info("Replay worker closed cleanly – in-flight jobs checkpointed");
  }
}

// ---------------------------------------------------------------------------
// Main shutdown orchestration
// ---------------------------------------------------------------------------

export interface ShutdownOptions {
  server: FastifyInstance;
  wss?: WebSocketServer;
  shutdownWorkerFn: (timeoutMs: number) => Promise<{ completed: number; remaining: number }>;
  timeoutMs?: number;
}

/**
 * Orchestrate a graceful shutdown:
 *
 * 1. Flip readiness state to "draining" so health checks return 503, telling
 *    the k8s load balancer to stop routing new traffic to this pod.
 * 2. Close WebSocket connections with code 1001.
 * 3. Drain / checkpoint the replay worker queue.
 * 4. Stop the Fastify HTTP server (which waits for in-flight HTTP requests).
 * 5. Flip readiness state to "stopped".
 */
export async function gracefulShutdown(opts: ShutdownOptions): Promise<void> {
  const { server, wss, shutdownWorkerFn, timeoutMs = 30_000 } = opts;

  // Step 1 – mark as draining so health checks return 503.
  setReadinessState("draining");

  // Step 2 – close WebSocket connections.
  if (wss) {
    await drainWebSocketConnections(wss, Math.min(timeoutMs / 3, 5_000));
  }

  // Step 3 – drain worker with ~half the remaining budget.
  const workerTimeoutMs = Math.round(timeoutMs * 0.5);
  try {
    const summary = await shutdownWorkerFn(workerTimeoutMs);
    logger.info("Worker drained", {
      completed: summary.completed,
      remaining: summary.remaining,
    });
  } catch (err) {
    logger.error("Worker drain error", { error: String(err) });
  }

  // Step 4 – stop accepting HTTP requests.
  await server.close();

  // Step 5 – mark fully stopped.
  setReadinessState("stopped");
  logger.info("Graceful shutdown complete");
}
