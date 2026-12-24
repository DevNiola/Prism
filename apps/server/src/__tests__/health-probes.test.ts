import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

// ---------------------------------------------------------------------------
// Mock Redis, BullMQ replayQueue, and config
// ---------------------------------------------------------------------------
const redisPingMock = vi.fn(async () => "PONG");
const queueWaitingCountMock = vi.fn(async () => 3);

vi.mock("../redis", () => ({
  getRedis: vi.fn(() => ({ ping: redisPingMock })),
  incrBy: vi.fn(async () => 1),
  setExpiry: vi.fn(async () => {}),
}));

vi.mock("../workers/queue", () => ({
  replayQueue: {
    getWaitingCount: queueWaitingCountMock,
  },
}));

vi.mock("../config", () => ({
  config: {
    sorobanRpcUrl: "https://soroban-testnet.stellar.org",
    rateLimit: {
      replayLimit: 100,
      defaultLimit: 100,
      windowSec: 60,
    },
  },
}));

const { healthRoutes, resetHealthProbeCache } = await import(
  "../routes/health"
);

async function buildApp(probeCacheTtlMs = 5_000): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.register(healthRoutes, { probeCacheTtlMs });
  await app.ready();
  return app;
}

describe("Health probes — /health/live and /health/ready", () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetHealthProbeCache();
    redisPingMock.mockReset().mockResolvedValue("PONG");
    queueWaitingCountMock.mockReset().mockResolvedValue(3);
    fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ jsonrpc: "2.0", id: 1, result: { status: "healthy" } }),
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("returns 200 on /health/live without probing external dependencies", async () => {
    redisPingMock.mockRejectedValue(new Error("Redis down"));
    queueWaitingCountMock.mockRejectedValue(new Error("Queue down"));
    fetchMock.mockRejectedValue(new Error("RPC down"));

    const app = await buildApp();
    try {
      const res = await app.inject({ method: "GET", url: "/health/live" });
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe("ok");
      expect(typeof res.json().uptime_seconds).toBe("number");
      expect(redisPingMock).not.toHaveBeenCalled();
      expect(queueWaitingCountMock).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("returns 200 with component latencies on /health/ready when all dependencies are up", async () => {
    const app = await buildApp();
    try {
      const res = await app.inject({ method: "GET", url: "/health/ready" });
      expect(res.statusCode).toBe(200);

      const body = res.json();
      expect(body.status).toBe("ok");
      expect(body.cached).toBe(false);
      expect(body.dependencies.redis.status).toBe("up");
      expect(body.dependencies.soroban_rpc.status).toBe("up");
      expect(body.dependencies.worker_queue.status).toBe("up");
      expect(body.dependencies.worker_queue.depth).toBe(3);
      expect(typeof body.dependencies.worker_queue.latency_ms).toBe("number");
    } finally {
      await app.close();
    }
  });

  it("liveness succeeds while readiness returns 503 with component detail when Soroban RPC is down", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({}),
    });

    const app = await buildApp();
    try {
      const liveRes = await app.inject({ method: "GET", url: "/health/live" });
      expect(liveRes.statusCode).toBe(200);

      const readyRes = await app.inject({ method: "GET", url: "/health/ready" });
      expect(readyRes.statusCode).toBe(503);

      const body = readyRes.json();
      expect(body.status).toBe("degraded");
      expect(body.dependencies.redis.status).toBe("up");
      expect(body.dependencies.worker_queue.status).toBe("up");
      expect(body.dependencies.soroban_rpc.status).toBe("down");
      expect(body.dependencies.soroban_rpc.error).toContain("503");
    } finally {
      await app.close();
    }
  });

  it("returns 503 with Redis error detail when Redis ping fails", async () => {
    redisPingMock.mockRejectedValue(new Error("ECONNREFUSED"));

    const app = await buildApp();
    try {
      const readyRes = await app.inject({ method: "GET", url: "/health/ready" });
      expect(readyRes.statusCode).toBe(503);
      const body = readyRes.json();
      expect(body.status).toBe("degraded");
      expect(body.dependencies.redis.status).toBe("down");
      expect(body.dependencies.redis.error).toContain("ECONNREFUSED");
    } finally {
      await app.close();
    }
  });

  it("caches readiness probe results briefly and coalesces concurrent requests to avoid probe storms", async () => {
    const app = await buildApp(5_000);
    try {
      // Burst of 5 concurrent readiness requests should coalesce into ONE probe
      const burst = await Promise.all(
        Array.from({ length: 5 }, () =>
          app.inject({ method: "GET", url: "/health/ready" }),
        ),
      );
      for (const r of burst) {
        expect(r.statusCode).toBe(200);
      }
      expect(redisPingMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(queueWaitingCountMock).toHaveBeenCalledTimes(1);

      // Immediate follow-up request returns cached result without calling dependencies
      const cachedRes = await app.inject({ method: "GET", url: "/health/ready" });
      expect(cachedRes.statusCode).toBe(200);
      expect(cachedRes.json().cached).toBe(true);
      expect(redisPingMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(queueWaitingCountMock).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it("re-probes dependencies once cache TTL expires", async () => {
    const app = await buildApp(20);
    try {
      const first = await app.inject({ method: "GET", url: "/health/ready" });
      expect(first.statusCode).toBe(200);
      expect(redisPingMock).toHaveBeenCalledTimes(1);

      await new Promise((r) => setTimeout(r, 35));

      redisPingMock.mockRejectedValueOnce(new Error("Redis restarted"));
      const second = await app.inject({ method: "GET", url: "/health/ready" });
      expect(second.statusCode).toBe(503);
      expect(second.json().cached).toBe(false);
      expect(redisPingMock).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
    }
  });
});
