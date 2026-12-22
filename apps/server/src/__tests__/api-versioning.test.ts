import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import Fastify, { type FastifyInstance, type FastifyPluginCallback } from "fastify";

// ---------------------------------------------------------------------------
// Mock heavy dependencies so the app boots without Redis / the AI provider
// ---------------------------------------------------------------------------
vi.mock("../session-store", () => {
  const sessions = new Map<string, any>();

  class SessionStore {
    constructor(_redisUrl: string) {}
    async connect() {}
    async disconnect() {}
    async create(opts: { txHash: string; network: string; wsUrl: string }) {
      const sessionId = `sess-${Math.random().toString(36).slice(2)}`;
      const token = `tok-${Math.random().toString(36).slice(2)}`;
      const now = new Date().toISOString();
      const meta = {
        sessionId,
        token,
        txHash: opts.txHash,
        network: opts.network,
        wsUrl: opts.wsUrl,
        createdAt: now,
        updatedAt: now,
        traceSnapshot: null,
      };
      sessions.set(sessionId, meta);
      return meta;
    }
    async get(sessionId: string) {
      return sessions.get(sessionId) ?? null;
    }
    async updateSnapshot(sessionId: string, snapshot: any) {
      const meta = sessions.get(sessionId);
      if (!meta) return false;
      meta.traceSnapshot = snapshot;
      meta.updatedAt = new Date().toISOString();
      return true;
    }
    async touch(sessionId: string) {
      return sessions.has(sessionId);
    }
    async delete(sessionId: string) {
      return sessions.delete(sessionId);
    }
    async verifyToken(sessionId: string, token: string) {
      return sessions.get(sessionId)?.token === token;
    }
  }

  return { SessionStore };
});

vi.mock("../budget", () => ({
  getBudgetStatus: vi.fn(async () => ({
    allowed: true,
    hourly_remaining: 900,
    daily_remaining: 4500,
    concurrent_active: 0,
    concurrent_limit: 5,
    hourly_reset_at: new Date().toISOString(),
    daily_reset_at: new Date().toISOString(),
  })),
  assertBudgetAvailableForKey: vi.fn(async () => {}),
  recordUsageForKey: vi.fn(async () => {}),
}));

vi.mock("../ai", () => ({
  explainError: vi.fn(async () => ({
    summary: "ok",
    detailed_explanation: "ok",
    suggested_fixes: [],
    tokens_used: 1,
    cached: false,
    request_id: "req",
  })),
}));

vi.mock("../cache", () => ({
  invalidateByTxHash: vi.fn(async () => 0),
  clearAll: vi.fn(async () => 0),
}));

vi.mock("../middleware/rate-limiter", () => ({
  defaultRateLimiter: async () => {},
  replayRateLimiter: async () => {},
}));

vi.mock("../redis", () => ({
  getRedis: vi.fn(() => ({ ping: async () => "PONG" })),
  cacheSet: vi.fn(async () => true),
  cacheGet: vi.fn(async () => null),
  cacheDel: vi.fn(async () => 0),
  scanKeys: vi.fn(async () => [] as string[]),
  incrBy: vi.fn(async () => 1),
  decrBy: vi.fn(async () => 0),
  setExpiry: vi.fn(async () => undefined),
}));

vi.mock("../workers/queue", () => ({
  replayQueue: {
    getJob: vi.fn(async () => null),
    getWaitingCount: vi.fn(async () => 0),
    getActiveCount: vi.fn(async () => 0),
    getFailedCount: vi.fn(async () => 0),
  },
}));

vi.mock("../config", () => ({
  config: {
    port: 3001,
    redisUrl: "redis://localhost:6379",
    sorobanRpcUrl: "https://rpc.testnet.local",
    jwtSecret: "test-secret",
    disableSessionAuth: false,
    gracefulShutdownTimeoutMs: 5_000,
    sessionTtl: 3600,
    ai: {
      apiKey: "test-key",
      apiBaseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      maxTokensPerRequest: 2048,
      temperature: 0.2,
      timeoutMs: 30_000,
    },
    budget: {
      hourlyTokenLimit: 1000,
      dailyTokenLimit: 5000,
      maxConcurrentRequests: 2,
    },
    cache: {
      decodeTtl: 86400,
      profileTtl: 3600,
      dedupWindowMs: 10_000,
    },
    rateLimit: {
      replayLimit: 5,
      defaultLimit: 30,
      windowSec: 60,
    },
    replay: { timeoutMs: 30_000 },
    apiVersioning: {
      sunsetHttpDate: "Wed, 22 Dec 2027 00:00:00 GMT",
      legacyAliasEnabled: true,
      supportedMajorVersion: 1,
    },
  },
}));

const SESSION_PAYLOAD = {
  txHash: "tx-versioning-1",
  network: "testnet",
  wsUrl: "ws://localhost:3002",
};

// ---------------------------------------------------------------------------
// App bootstrap mirroring index.ts: version guard + /api/v1 + legacy /api
// ---------------------------------------------------------------------------
async function buildApp(): Promise<FastifyInstance> {
  const { registerApiVersioning, VERSIONED_PREFIX } = await import(
    "../middleware/version"
  );
  const { replayRoutes } = await import("../routes/replay");
  const { sessionRoutes } = await import("../routes/session");
  const { aiRoutes } = await import("../routes/ai");
  const { cacheRoutes } = await import("../routes/cache");
  const { openapiRoute } = await import("../routes/openapi");

  const app = Fastify({ logger: false });

  registerApiVersioning(app);

  const plugins: Array<FastifyPluginCallback> = [
    replayRoutes as unknown as FastifyPluginCallback,
    sessionRoutes as unknown as FastifyPluginCallback,
    aiRoutes as unknown as FastifyPluginCallback,
    cacheRoutes as unknown as FastifyPluginCallback,
  ];

  for (const plugin of plugins) {
    app.register(plugin, { prefix: VERSIONED_PREFIX });
  }
  for (const plugin of plugins) {
    app.register(plugin, { prefix: "/api" });
  }

  app.register(openapiRoute);

  return app;
}

describe("API versioning", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("serves the stable v1 surface", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/session",
      payload: SESSION_PAYLOAD,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().sessionId).toBeTruthy();
  });

  it("serves other plugins under the versioned prefix", async () => {
    const budget = await app.inject({ method: "GET", url: "/api/v1/ai/budget" });
    expect(budget.statusCode).toBe(200);

    const cacheStats = await app.inject({ method: "GET", url: "/api/v1/cache/stats" });
    expect(cacheStats.statusCode).toBe(200);
  });

  it("keeps serving the deprecated legacy alias with deprecation headers", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/session",
      payload: SESSION_PAYLOAD,
    });

    expect(res.statusCode).toBe(201);
    expect(res.headers.deprecation).toMatch(/^@\d+$/);
    expect(res.headers.sunset).toBe("Wed, 22 Dec 2027 00:00:00 GMT");
    expect(String(res.headers.link)).toContain('rel="successor-version"');
    expect(String(res.headers.link)).toContain('rel="deprecation"');
    expect(String(res.headers.link)).toContain("/api/v1/session");
    expect(String(res.headers["x-api-version"])).toContain("legacy alias");
    expect(String(res.headers.warning)).toContain("299");
  });

  it("rejects unknown major versions with structured guidance", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v2/session",
      payload: SESSION_PAYLOAD,
    });

    expect(res.statusCode).toBe(404);
    const body = res.json();
    expect(body.code).toBe("UNSUPPORTED_API_VERSION");
    expect(body.supported_versions).toEqual(["v1"]);
    expect(body.latest_version).toBe("v1");
    expect(body.versioned_example).toBe("/api/v1/session");
    expect(body.docs).toBe("/v1/openapi.json");
    expect(body.message).toContain("Use v1");
  });

  it("rejects unknown major versions on any subpath, including unknown routes", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v9/does/not/exist" });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe("UNSUPPORTED_API_VERSION");
  });

  it("deprecates each legacy route without deprecating its stable v1 counterpart", async () => {
    const versioned = await app.inject({
      method: "DELETE",
      url: "/api/v1/cache/some-key",
    });
    expect(versioned.statusCode).toBe(200);
    expect(versioned.headers.deprecation).toBeUndefined();
    expect(versioned.headers.sunset).toBeUndefined();

    const legacy = await app.inject({
      method: "DELETE",
      url: "/api/cache/some-key",
    });
    expect(legacy.statusCode).toBe(200);
    expect(legacy.headers.deprecation).toMatch(/^@\d+$/);
    expect(legacy.headers.sunset).toBe("Wed, 22 Dec 2027 00:00:00 GMT");
    expect(String(legacy.headers.link)).toContain("/api/v1/cache/some-key");
  });

  it("does not attach deprecation headers to non-deprecated v1 routes", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/session",
      payload: SESSION_PAYLOAD,
    });
    expect(res.statusCode).toBe(201);
    expect(res.headers.deprecation).toBeUndefined();
    expect(res.headers.sunset).toBeUndefined();
  });

  it("publishes the contract with versioned paths", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/openapi.json" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Object.keys(body.paths)).toContain("/api/v1/session");
    expect(Object.keys(body.paths)).not.toContain("/api/session");
  });
});
