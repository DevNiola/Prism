import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { config } from "../config";
import { getStatus } from "../redis";
import { replayQueue } from "../workers/queue";
import { sorobanRpc } from "../rpc/client";
import { defaultRateLimiter } from "../middleware/rate-limiter";
import { getReadinessState } from "../shutdown";

export const DEFAULT_PROBE_CACHE_TTL_MS = 5_000;

export type DependencyStatus<T extends object = object> =
  | ({ status: "up"; latency_ms: number } & T)
  | { status: "down"; latency_ms: number; error: string };

export interface ReadinessDependencies {
  redis: DependencyStatus;
  soroban_rpc: DependencyStatus;
  worker_queue: DependencyStatus<{ depth: number }>;
}

export interface ReadinessPayload {
  status: "ok" | "degraded";
  version: string;
  checked_at: string;
  cached: boolean;
  dependencies: ReadinessDependencies;
}

export interface HealthRouteOptions {
  /** Override readiness probe cache TTL (ms). Defaults to HEALTH_PROBE_CACHE_TTL_MS or 5000ms. */
  probeCacheTtlMs?: number;
}

interface CachedReadiness {
  healthy: boolean;
  dependencies: ReadinessDependencies;
  checkedAtMs: number;
}

let cachedReadiness: CachedReadiness | null = null;
let inFlightProbe: Promise<CachedReadiness> | null = null;

/** Clears cached readiness probe state (primarily for unit tests). */
export function resetHealthProbeCache(): void {
  cachedReadiness = null;
  inFlightProbe = null;
}

function resolveProbeCacheTtlMs(override?: number): number {
  if (override !== undefined && Number.isFinite(override) && override >= 0) {
    return override;
  }
  const raw = process.env.HEALTH_PROBE_CACHE_TTL_MS;
  if (raw !== undefined && raw.trim() !== "") {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return DEFAULT_PROBE_CACHE_TTL_MS;
}

async function checkDependency<T extends object>(
  check: () => Promise<T>,
): Promise<DependencyStatus<T>> {
  const startedAt = Date.now();
  try {
    const details = await check();
    return {
      status: "up",
      latency_ms: Math.max(0, Date.now() - startedAt),
      ...details,
    };
  } catch (error) {
    return {
      status: "down",
      latency_ms: Math.max(0, Date.now() - startedAt),
      error: error instanceof Error ? error.message : "Dependency check failed",
    };
  }
}

async function probeAllDependencies(): Promise<CachedReadiness> {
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
      const result = (await response.json()) as {
        error?: { message?: string };
      };
      if (result.error) {
        throw new Error(result.error.message || "RPC health request failed");
      }
      return {};
    }),
    checkDependency(async () => ({
      depth: await replayQueue.getWaitingCount(),
    })),
  ]);

  const dependencies: ReadinessDependencies = {
    redis,
    soroban_rpc: sorobanRpc,
    worker_queue: workerQueue,
  };
  const healthy = Object.values(dependencies).every(
    (dependency) => dependency.status === "up",
  );

  return {
    healthy,
    dependencies,
    checkedAtMs: Date.now(),
  };
}

/**
 * Evaluates dependency readiness with brief result caching and single-flight
 * coalescing to prevent probe storms against Redis, Soroban RPC, and BullMQ.
 */
async function evaluateReadiness(
  cacheTtlMs: number,
): Promise<{ healthy: boolean; payload: ReadinessPayload }> {
  const now = Date.now();
  if (
    cacheTtlMs > 0 &&
    cachedReadiness !== null &&
    now - cachedReadiness.checkedAtMs < cacheTtlMs
  ) {
    return {
      healthy: cachedReadiness.healthy,
      payload: {
        status: cachedReadiness.healthy ? "ok" : "degraded",
        version: "0.1.0",
        checked_at: new Date(cachedReadiness.checkedAtMs).toISOString(),
        cached: true,
        dependencies: cachedReadiness.dependencies,
      },
    };
  }

  if (!inFlightProbe) {
    inFlightProbe = probeAllDependencies()
      .then((result) => {
        cachedReadiness = result;
        return result;
      })
      .finally(() => {
        inFlightProbe = null;
      });
  }

  const fresh = await inFlightProbe;
  return {
    healthy: fresh.healthy,
    payload: {
      status: fresh.healthy ? "ok" : "degraded",
      version: "0.1.0",
      checked_at: new Date(fresh.checkedAtMs).toISOString(),
      cached: false,
      dependencies: fresh.dependencies,
    },
  };
}

export async function healthRoutes(
  app: FastifyInstance,
  options: HealthRouteOptions = {},
) {
  const cacheTtlMs = resolveProbeCacheTtlMs(options.probeCacheTtlMs);

  /**
   * Liveness probe — lightweight process sanity check with zero external
   * dependency calls so Kubernetes never restarts healthy pods during
   * upstream RPC or Redis outages.
   */
  app.get("/health/live", async (_request, reply) => {
    return reply.status(200).send({
      status: "ok",
      uptime_seconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  /**
   * Readiness probe — verifies Redis ping, Soroban RPC health, and replay
   * queue latency with brief caching to avoid probe storms.
   * Returns 200 when ready or 503 with component-level details when degraded.
   */
  const readinessHandler = async (
    _request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    const { healthy, payload } = await evaluateReadiness(cacheTtlMs);
    return reply.status(healthy ? 200 : 503).send(payload);
  };

  app.get("/health/ready", { preHandler: [defaultRateLimiter] }, readinessHandler);
  app.get("/v1/health/ready", { preHandler: [defaultRateLimiter] }, readinessHandler);

  /**
   * Legacy combined health endpoint — kept for backward compatibility.
   * Redirects to the readiness probe.
   */
  app.get(
    "/health",
    { preHandler: [defaultRateLimiter] },
    async (_request, reply) => {
      return reply.redirect("/health/ready");
    },
  );
}
