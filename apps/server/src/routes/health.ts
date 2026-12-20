import type { FastifyInstance } from "fastify";
import { config } from "../config";
import { getStatus } from "../redis";
import { replayQueue } from "../workers/queue";
import { defaultRateLimiter } from "../middleware/rate-limiter";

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
  app.get("/health", { preHandler: [defaultRateLimiter] }, async (_request, reply) => {
    // Redis connection status is derived from the shared singleton – no live
    // ping needed here because the background health check keeps it current.
    const redisConnectionStatus = getStatus(); // "connected" | "degraded" | "disconnected"

    const [sorobanRpc, workerQueue] = await Promise.all([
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

    // Redis is considered "up" only when it is fully connected.
    const redisUp = redisConnectionStatus === "connected";
    const dependencies = {
      redis: {
        status: redisUp ? "up" : "down",
        connection: redisConnectionStatus,
        latency_ms: 0,
      },
      soroban_rpc: sorobanRpc,
      worker_queue: workerQueue,
    };

    const healthy =
      redisUp &&
      sorobanRpc.status === "up" &&
      workerQueue.status === "up";

    return reply.status(healthy ? 200 : 503).send({
      status: healthy ? "ok" : "degraded",
      version: "0.1.0",
      dependencies,
    });
  });
}
