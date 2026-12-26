import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Mock Redis client
// ---------------------------------------------------------------------------
const sortedSets = new Map<string, Map<string, number>>();
let redisAvailable = true;

vi.mock("../redis/client", () => ({
  getRedis: vi.fn(() => {
    if (!redisAvailable) throw new Error("Redis unavailable");
    return {
      eval: vi.fn(
        async (
          script: string,
          numkeys: number,
          key: string,
          now: string,
          cutoff: string,
          limit: string,
          windowMs: string,
        ) => {
          const nowN = Number(now);
          const cutoffN = Number(cutoff);
          const limitN = Number(limit);
          const windowMsN = Number(windowMs);

          if (!sortedSets.has(key)) sortedSets.set(key, new Map());
          const set = sortedSets.get(key)!;

          // Remove expired
          for (const [member, score] of set.entries()) {
            if (score <= cutoffN) set.delete(member);
          }

          const count = set.size;
          if (count >= limitN) return [0, 0];

          const member = `${nowN}:${Math.random()}`;
          set.set(member, nowN);
          const remaining = limitN - count - 1;
          return [1, remaining];
        },
      ),
    };
  }),
}));

const {
  checkRateLimit,
  resolveRouteClass,
  extractApiKey,
  DEFAULT_QUOTAS,
} = await import("../middleware/rate-limiter");

describe("Rate limiter — route class resolution", () => {
  it("maps /api/ai/* to ai class", () => {
    expect(resolveRouteClass("/api/ai/explain")).toBe("ai");
  });

  it("maps /api/replay to replay class", () => {
    expect(resolveRouteClass("/api/replay")).toBe("replay");
  });

  it("maps unknown routes to default", () => {
    expect(resolveRouteClass("/api/health")).toBe("default");
  });

  it("maps /admin/* to admin class", () => {
    expect(resolveRouteClass("/admin/users")).toBe("admin");
  });
});

describe("Rate limiter — Redis-backed enforcement", () => {
  beforeEach(() => {
    sortedSets.clear();
    redisAvailable = true;
  });

  it("allows requests under the limit", async () => {
    const result = await checkRateLimit("key-1", "default");
    expect(result.allowed).toBe(true);
    expect(result.usedFallback).toBe(false);
    expect(result.limit).toBe(DEFAULT_QUOTAS.default.limit);
  });

  it("blocks requests over the limit", async () => {
    const quota = { default: { limit: 3, windowSeconds: 60 }, ai: DEFAULT_QUOTAS.ai, replay: DEFAULT_QUOTAS.replay, admin: DEFAULT_QUOTAS.admin };
    
    for (let i = 0; i < 3; i++) {
      await checkRateLimit("key-limited", "default", quota);
    }
    const result = await checkRateLimit("key-limited", "default", quota);
    expect(result.allowed).toBe(false);
    expect(result.remaining).toBe(0);
  });

  it("tracks remaining count correctly", async () => {
    const quota = { default: { limit: 5, windowSeconds: 60 }, ai: DEFAULT_QUOTAS.ai, replay: DEFAULT_QUOTAS.replay, admin: DEFAULT_QUOTAS.admin };
    
    const first = await checkRateLimit("key-remaining", "default", quota);
    expect(first.remaining).toBe(4);

    const second = await checkRateLimit("key-remaining", "default", quota);
    expect(second.remaining).toBe(3);
  });

  it("includes resetAt as a future Unix timestamp", async () => {
    const before = Math.floor(Date.now() / 1000);
    const result = await checkRateLimit("key-reset", "default");
    expect(result.resetAt).toBeGreaterThan(before);
  });

  it("isolates different API keys", async () => {
    const quota = { default: { limit: 2, windowSeconds: 60 }, ai: DEFAULT_QUOTAS.ai, replay: DEFAULT_QUOTAS.replay, admin: DEFAULT_QUOTAS.admin };
    
    await checkRateLimit("key-a", "default", quota);
    await checkRateLimit("key-a", "default", quota);
    // key-a is now at limit

    const resultB = await checkRateLimit("key-b", "default", quota);
    expect(resultB.allowed).toBe(true); // key-b has its own bucket
  });

  it("isolates different route classes for the same key", async () => {
    const quota = { default: { limit: 1, windowSeconds: 60 }, ai: { limit: 10, windowSeconds: 60 }, replay: DEFAULT_QUOTAS.replay, admin: DEFAULT_QUOTAS.admin };
    
    await checkRateLimit("key-class", "default", quota); // exhaust default
    const aiResult = await checkRateLimit("key-class", "ai", quota);
    expect(aiResult.allowed).toBe(true); // ai bucket is separate
  });
});

describe("Rate limiter — concurrent replica behavior", () => {
  beforeEach(() => {
    sortedSets.clear();
    redisAvailable = true;
  });

  it("enforces quota across concurrent requests sharing Redis state", async () => {
    const quota = {
      default: { limit: 5, windowSeconds: 60 },
      ai: DEFAULT_QUOTAS.ai,
      replay: DEFAULT_QUOTAS.replay,
      admin: DEFAULT_QUOTAS.admin,
    };

    // Simulate 10 concurrent requests from two "replicas"
    const requests = Array.from({ length: 10 }, (_, i) =>
      checkRateLimit("shared-key", "default", quota),
    );
    const results = await Promise.all(requests);

    const allowed = results.filter((r) => r.allowed).length;
    const blocked = results.filter((r) => !r.allowed).length;

    // Exactly 5 should be allowed (quota limit), 5 blocked
    expect(allowed).toBe(5);
    expect(blocked).toBe(5);
  });
});

describe("Rate limiter — Redis fallback", () => {
  beforeEach(() => {
    sortedSets.clear();
  });

  it("falls back to in-memory when Redis is unavailable", async () => {
    redisAvailable = false;
    const result = await checkRateLimit("key-fallback", "default");
    expect(result.allowed).toBe(true);
    expect(result.usedFallback).toBe(true);
  });

  it("still enforces limits in fallback mode", async () => {
    redisAvailable = false;
    const quota = { default: { limit: 2, windowSeconds: 60 }, ai: DEFAULT_QUOTAS.ai, replay: DEFAULT_QUOTAS.replay, admin: DEFAULT_QUOTAS.admin };
    
    await checkRateLimit("key-mem-limited", "default", quota);
    await checkRateLimit("key-mem-limited", "default", quota);
    const result = await checkRateLimit("key-mem-limited", "default", quota);
    
    expect(result.allowed).toBe(false);
    expect(result.usedFallback).toBe(true);
  });
});
