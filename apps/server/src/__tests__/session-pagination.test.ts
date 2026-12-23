/**
 * Tests for issue #675:
 *   - Cursor pagination stability under concurrent inserts
 *   - Filter validation (network, errorCode, date range)
 *   - Bad-input → 400 responses
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import Fastify, { FastifyInstance } from "fastify";

// ---------------------------------------------------------------------------
// Mocks – same pattern as api.test.ts
// ---------------------------------------------------------------------------

vi.mock("../session-store", () => {
  // Minimal in-memory implementation that mirrors the real SessionStore API
  // including the new `list` method.

  const sessions = new Map<string, any>();
  const indexOrder: string[] = []; // insertion order = creation order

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
      indexOrder.push(sessionId);
      return meta;
    }

    async get(sessionId: string) {
      return sessions.get(sessionId) ?? null;
    }

    async list(query: any = {}) {
      const { encodeCursor, decodeCursor, SESSION_PAGE_SIZE_DEFAULT, SESSION_PAGE_SIZE_MAX } =
        await import("../validators/schemas");

      const limit = Math.min(
        Math.max(1, query.limit ?? SESSION_PAGE_SIZE_DEFAULT),
        SESSION_PAGE_SIZE_MAX,
      );

      // newest-first
      const all = [...indexOrder]
        .reverse()
        .map((id) => sessions.get(id))
        .filter(Boolean);

      let startIdx = 0;
      if (query.cursor) {
        const payload = decodeCursor(query.cursor);
        if (!payload) throw Object.assign(new Error("Invalid cursor"), { statusCode: 400 });
        const idx = all.findIndex(
          (s: any) => s.sessionId === payload.sessionId,
        );
        if (idx !== -1) startIdx = idx + 1;
      }

      let filtered = all.slice(startIdx);

      if (query.network) filtered = filtered.filter((s: any) => s.network === query.network);
      if (query.from) filtered = filtered.filter((s: any) => new Date(s.createdAt) >= new Date(query.from));
      if (query.to) filtered = filtered.filter((s: any) => new Date(s.createdAt) <= new Date(query.to));
      if (query.errorCode) {
        filtered = filtered.filter((s: any) =>
          (s.traceSnapshot?.error ?? "").toLowerCase().includes(query.errorCode.toLowerCase()),
        );
      }
      if (query.errorSeverity && query.errorSeverity !== "none") {
        filtered = filtered.filter((s: any) => !!(s.traceSnapshot?.error));
      }

      const page = filtered.slice(0, limit);
      const hasMore = filtered.length > limit;
      let nextCursor: string | null = null;
      if (hasMore && page.length > 0) {
        const last = page[page.length - 1];
        nextCursor = encodeCursor({ createdAt: last.createdAt, sessionId: last.sessionId });
      }

      return {
        sessions: page.map(({ token: _t, ...rest }: any) => rest),
        nextCursor,
        total: sessions.size,
      };
    }

    async updateSnapshot(sessionId: string, snapshot: any) {
      const meta = sessions.get(sessionId);
      if (!meta) return false;
      meta.traceSnapshot = snapshot;
      return true;
    }
    async touch(sessionId: string) { return sessions.has(sessionId); }
    async delete(sessionId: string) {
      const idx = indexOrder.indexOf(sessionId);
      if (idx !== -1) indexOrder.splice(idx, 1);
      return sessions.delete(sessionId);
    }
    async verifyToken(sessionId: string, token: string) {
      return sessions.get(sessionId)?.token === token;
    }

    static __sessions = sessions;
    static __indexOrder = indexOrder;
  }

  return { SessionStore };
});

vi.mock("../budget", () => ({
  checkReplayBudget: vi.fn(async () => {}),
  getBudgetStatus: vi.fn(async () => ({ allowed: true })),
  assertBudgetAvailable: vi.fn(async () => {}),
  acquireConcurrency: vi.fn(async () => 1),
  releaseConcurrency: vi.fn(async () => 0),
  BudgetExceededError: class extends Error {},
  ConcurrencyLimitError: class extends Error {},
}));

vi.mock("../workers/queue", () => ({
  replayQueue: {
    getWaitingCount: vi.fn(async () => 0),
    getActiveCount: vi.fn(async () => 0),
    pause: vi.fn(async () => {}),
  },
}));

vi.mock("../redis", () => ({
  getRedis: vi.fn(() => ({ ping: vi.fn(async () => "PONG") })),
}));

vi.mock("../config", () => ({
  config: {
    port: 3001,
    redisUrl: "redis://localhost:6379",
    sorobanRpcUrl: "https://soroban-testnet.stellar.org",
    gratBinaryPath: "grat",
    logLevel: "silent",
    jwtSecret: "test-secret",
    disableSessionAuth: true,
    gracefulShutdownTimeoutMs: 5000,
    ai: { apiKey: "", apiBaseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", maxTokensPerRequest: 2048, temperature: 0.2, timeoutMs: 30000 },
    budget: { hourlyTokenLimit: 100000, dailyTokenLimit: 1000000, maxConcurrentRequests: 5, cpuWarningThresholdPercent: 80, memoryWarningThresholdPercent: 80, alertWebhookUrl: "" },
    cache: { decodeTtl: 300, profileTtl: 3600, dedupWindowMs: 10000 },
    rateLimit: { replayLimit: 5, defaultLimit: 100, windowSec: 60 },
  },
  assertValidConfig: vi.fn(),
}));

// ---------------------------------------------------------------------------
// App fixture
// ---------------------------------------------------------------------------

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify({ logger: false });
  const { SessionStore } = await import("../session-store");
  const store = new SessionStore("redis://localhost:6379");
  await store.connect();
  app.decorate("sessionStore", store);
  const { sessionRoutes } = await import("../routes/session");
  await app.register(sessionRoutes, { prefix: "/api" });
  await app.ready();

  // Seed 25 sessions so pagination is exercisable.
  for (let i = 0; i < 25; i++) {
    await store.create({
      txHash: `tx-${i}`,
      network: i % 2 === 0 ? "testnet" : "mainnet",
      wsUrl: "ws://localhost:9000",
    });
  }
});

afterAll(async () => {
  await app.close();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("GET /api/sessions – cursor pagination", () => {
  it("returns default page size of 20", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sessions" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.sessions).toHaveLength(20);
    expect(typeof body.nextCursor).toBe("string");
    expect(body.total).toBeGreaterThanOrEqual(25);
  });

  it("honours the limit parameter", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sessions?limit=5" });
    expect(res.statusCode).toBe(200);
    expect(res.json().sessions).toHaveLength(5);
  });

  it("paginates without duplicates or gaps under stable data", async () => {
    const seen = new Set<string>();
    let cursor: string | undefined;

    do {
      const url = cursor ? `/api/sessions?limit=10&cursor=${cursor}` : "/api/sessions?limit=10";
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      for (const s of body.sessions) {
        expect(seen.has(s.sessionId)).toBe(false); // no duplicates
        seen.add(s.sessionId);
      }
      cursor = body.nextCursor ?? undefined;
    } while (cursor);

    expect(seen.size).toBeGreaterThanOrEqual(25);
  });

  it("is stable under a concurrent insert mid-pagination", async () => {
    // Fetch page 1 then insert a new session, then fetch page 2.
    // The previously seen IDs must not reappear on page 2.
    const page1Res = await app.inject({ method: "GET", url: "/api/sessions?limit=10" });
    expect(page1Res.statusCode).toBe(200);
    const page1 = page1Res.json();
    const page1Ids = new Set(page1.sessions.map((s: any) => s.sessionId));

    // Concurrent insert.
    const { SessionStore } = await import("../session-store");
    const store = (app as any).sessionStore as InstanceType<typeof SessionStore>;
    await store.create({ txHash: "tx-concurrent", network: "testnet", wsUrl: "ws://localhost:9000" });

    if (page1.nextCursor) {
      const page2Res = await app.inject({
        method: "GET",
        url: `/api/sessions?limit=10&cursor=${page1.nextCursor}`,
      });
      expect(page2Res.statusCode).toBe(200);
      const page2 = page2Res.json();
      for (const s of page2.sessions) {
        expect(page1Ids.has(s.sessionId)).toBe(false);
      }
    }
  });

  it("returns 400 for a malformed cursor", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sessions?cursor=!!!notbase64" });
    expect(res.statusCode).toBe(400);
  });
});

describe("GET /api/sessions – filters", () => {
  it("filters by network", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sessions?network=mainnet&limit=100" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    for (const s of body.sessions) {
      expect(s.network).toBe("mainnet");
    }
  });

  it("rejects an unknown network with 400", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sessions?network=unknownnet" });
    expect(res.statusCode).toBe(400);
  });

  it("rejects an invalid date-time with 400", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sessions?from=not-a-date" });
    expect(res.statusCode).toBe(400);
  });

  it("rejects from > to with 400", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/sessions?from=2030-01-01T00:00:00Z&to=2020-01-01T00:00:00Z",
    });
    expect(res.statusCode).toBe(400);
  });

  it("rejects limit=0 with 400", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sessions?limit=0" });
    expect(res.statusCode).toBe(400);
  });

  it("rejects limit=101 with 400", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sessions?limit=101" });
    expect(res.statusCode).toBe(400);
  });

  it("rejects unknown errorSeverity with 400", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sessions?errorSeverity=critical" });
    expect(res.statusCode).toBe(400);
  });
});
