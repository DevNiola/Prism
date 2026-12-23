import type { FastifyInstance } from "fastify";
import { config } from "../config";
import { getRedis } from "../redis";
import { replayQueue } from "../workers/queue";
import { defaultRateLimiter } from "../middleware/rate-limiter";
import { getReadinessState } from "../shutdown";

type DependencyStatus<T extends object = object> =
  | ({ status: "up"; latency_ms: number } & T)
  | { status: "down"; latency_ms: number; error: string };

async function checkDependency<T extends object>(
  check: () => Promise<T>,
): Promise<DependencyStatus<T>> {
  const startedAt = Date.now();
  try {
    return {
      status: "up",
      latency_ms: Date.now() - startedAt,
      ...(await check()),
    };
  } catch (error) {
    return {
      status: "down",
      latency_ms: Date.now() - startedAt,
      error: error instanceof Error ? error.message : "Dependency check failed",
    };
  }
}

export async function healthRoutes(app: FastifyInstance) {
  /**
   * GET /health  –  full dependency health check.
   *
   * Returns 503 when any dependency is down OR when the server is draining
   * (SIGTERM received) so the k8s load balancer stops routing new requests.
   */
  app.get("/health", { preHandler: [defaultRateLimiter] }, async (_request, reply) => {
    const readiness = getReadinessState();

    // During graceful shutdown we want k8s to stop sending new traffic.
    // Return 503 immediately without probing dependencies to keep latency low.
    if (readiness === "draining" || readiness === "stopped") {
      return reply.status(503).send({
        status: "draining",
        readiness,
        version: "0.1.0",
        message: "Server is shutting down and no longer accepting new requests.",
      });
    }

    const [redis, sorobanRpc, workerQueue] = await Promise.all([
      checkDependency(async () => {
        await getRedis().ping();
        return {};
      }),
      checkDependency(async () => {
        const response = await fetch(config.sorobanRpcUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "getHealth",
          }),
          signal: AbortSignal.timeout(5_000),
        });
        if (!response.ok) {
          throw new Error(`RPC returned HTTP ${response.status}`);
        }
        const result = (await response.json()) as { error?: { message?: string } };
        if (result.error) {
          throw new Error(result.error.message || "RPC health request failed");
        }
        return {};
      }),
      checkDependency(async () => ({
        depth: await replayQueue.getWaitingCount(),
      })),
    ]);

    const dependencies = { redis, soroban_rpc: sorobanRpc, worker_queue: workerQueue };
    const healthy = Object.values(dependencies).every(
      (dependency) => dependency.status === "up",
    );

    return reply.status(healthy ? 200 : 503).send({
      status: healthy ? "ok" : "degraded",
      readiness,
      version: "0.1.0",
      dependencies,
    });
  });

  /**
   * GET /readyz  –  lightweight readiness probe for k8s.
   *
   * Returns 200 when the server is ready to accept requests, 503 otherwise.
   * This is intentionally cheaper than /health (no dependency probes) so the
   * kubelet can call it frequently without overhead.
   */
  app.get("/readyz", async (_request, reply) => {
    const state = getReadinessState();
    if (state === "ready") {
      return reply.status(200).send({ status: "ready" });
    }
    return reply.status(503).send({ status: state });
  });
}
