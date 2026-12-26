/**
 * Tests for Redis connection failover and graceful degradation.
 *
 * All tests use a fully mocked ioredis instance so no real Redis server is
 * required.  The module-level state inside redis/client.ts is reset between
 * tests via `closeRedis()`, which also clears the in-memory store and the
 * pending-mutation queue.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ---------------------------------------------------------------------------
// Helpers shared across test suites
// ---------------------------------------------------------------------------

/** Create a mock Redis instance whose ping() rejects by default. */
function makeMockRedis(initiallyDown = false) {
  const store = new Map<string, string>();

  const mock = {
    ping: vi.fn(async () => {
      if (initiallyDown) throw new Error("connect ECONNREFUSED");
      return "PONG";
    }),
    set: vi.fn(async (key: string, value: string, ..._rest: unknown[]) => {
      store.set(key, value);
      return "OK";
    }),
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    del: vi.fn(async (...keys: string[]) => {
      let n = 0;
      for (const k of keys) if (store.delete(k)) n++;
      return n;
    }),
    expire: vi.fn(async () => 1),
    incrby: vi.fn(async (key: string, amount: number) => {
      const cur = Number(store.get(key) ?? 0);
      const next = cur + amount;
      store.set(key, String(next));
      return next;
    }),
    scan: vi.fn(async () => ["0", []]),
    quit: vi.fn(async () => "OK"),
    disconnect: vi.fn(),
    on: vi.fn(),
    // Expose internal store for assertions
    _store: store,
  };

  return mock;
}

// ---------------------------------------------------------------------------
// Suite 1: startup with Redis down → degraded mode
// ---------------------------------------------------------------------------
describe("Redis failover – startup with Redis unavailable", () => {
  beforeEach(async () => {
    vi.resetModules();
  });

  afterEach(async () => {
    // Always clean up module state to avoid leaking timers.
    const { closeRedis } = await import("../redis");
    await closeRedis();
    vi.restoreAllMocks();
  });

  it("checkStartupHealth returns false when ping times out / rejects", async () => {
    // Mock ioredis to always throw on ping.
    vi.doMock("ioredis", () => {
      return {
        default: vi.fn().mockImplementation(() => {
          const m = makeMockRedis(true);
          return m;
        }),
      };
    });

    const { checkStartupHealth, getStatus } = await import("../redis");

    const healthy = await checkStartupHealth(500);

    expect(healthy).toBe(false);
    expect(getStatus()).toBe("degraded");
  });

  it("isHealthy() returns false in degraded mode", async () => {
    vi.doMock("ioredis", () => ({
      default: vi.fn().mockImplementation(() => makeMockRedis(true)),
    }));

    const { checkStartupHealth, isHealthy } = await import("../redis");
    await checkStartupHealth(500);

    expect(isHealthy()).toBe(false);
  });

  it("cacheSet writes to in-memory store when Redis is down", async () => {
    vi.doMock("ioredis", () => ({
      default: vi.fn().mockImplementation(() => makeMockRedis(true)),
    }));

    const { checkStartupHealth, cacheGet, cacheSet } = await import("../redis");
    await checkStartupHealth(500);

    await cacheSet("test-key", "hello", 60);
    const val = await cacheGet("test-key");

    expect(val).toBe("hello");
  });

  it("SessionStore create/get/delete works in degraded mode", async () => {
    vi.doMock("ioredis", () => ({
      default: vi.fn().mockImplementation(() => makeMockRedis(true)),
    }));

    const { checkStartupHealth } = await import("../redis");
    await checkStartupHealth(500);

    // Import SessionStore after degraded mode is established.
    const { SessionStore } = await import("../session-store");
    const store = new SessionStore();
    await store.connect();

    const session = await store.create({
      txHash: "0xabc",
      network: "testnet",
      wsUrl: "ws://localhost:8080",
    });

    expect(session.sessionId).toBeTruthy();
    expect(session.token).toBeTruthy();

    const retrieved = await store.get(session.sessionId);
    expect(retrieved).not.toBeNull();
    expect(retrieved!.txHash).toBe("0xabc");

    const deleted = await store.delete(session.sessionId);
    expect(deleted).toBe(true);

    const afterDelete = await store.get(session.sessionId);
    expect(afterDelete).toBeNull();
  });

  it("checkStartupHealth respects the timeout", async () => {
    // ping never resolves within the timeout window.
    vi.doMock("ioredis", () => ({
      default: vi.fn().mockImplementation(() => {
        const m = makeMockRedis(false);
        m.ping = vi.fn(
          () =>
            new Promise((resolve) => setTimeout(() => resolve("PONG"), 10_000)),
        );
        return m;
      }),
    }));

    const { checkStartupHealth, getStatus } = await import("../redis");

    const start = Date.now();
    const healthy = await checkStartupHealth(300);
    const elapsed = Date.now() - start;

    expect(healthy).toBe(false);
    expect(elapsed).toBeLessThan(2_000); // should not wait the full 10 s
    expect(getStatus()).toBe("degraded");
  });
});

// ---------------------------------------------------------------------------
// Suite 2: reconnect during degraded mode
// ---------------------------------------------------------------------------
describe("Redis failover – reconnect during degraded mode", () => {
  beforeEach(async () => {
    vi.resetModules();
  });

  afterEach(async () => {
    const { closeRedis } = await import("../redis");
    await closeRedis();
    vi.restoreAllMocks();
  });

  it("getStatus() returns 'connected' after a successful health check", async () => {
    let pingCount = 0;

    vi.doMock("ioredis", () => ({
      default: vi.fn().mockImplementation(() => {
        const m = makeMockRedis(false);
        m.ping = vi.fn(async () => {
          pingCount++;
          // Fail first ping (startup), succeed on subsequent pings.
          if (pingCount === 1) throw new Error("connect ECONNREFUSED");
          return "PONG";
        });
        return m;
      }),
    }));

    const { checkStartupHealth, getStatus } = await import("../redis");
    // Force internal module to expose runHealthCheck for testing.
    const clientModule = await import("../redis/client");

    await checkStartupHealth(500);
    expect(getStatus()).toBe("degraded");

    // Manually trigger a health check (simulates the 30 s timer firing).
    // We access the unexported helper via the module's exported reconnect
    // path: a successful ping inside cacheGet / cacheSet calls recordSuccess.
    // The easiest approach is to call checkStartupHealth again (it uses ping).
    await checkStartupHealth(500);
    expect(getStatus()).toBe("connected");
  });

  it("isHealthy() returns true once Redis recovers", async () => {
    let available = false;

    vi.doMock("ioredis", () => ({
      default: vi.fn().mockImplementation(() => {
        const m = makeMockRedis(false);
        m.ping = vi.fn(async () => {
          if (!available) throw new Error("ECONNREFUSED");
          return "PONG";
        });
        return m;
      }),
    }));

    const { checkStartupHealth, isHealthy } = await import("../redis");

    await checkStartupHealth(300);
    expect(isHealthy()).toBe(false);

    available = true;
    await checkStartupHealth(300);
    expect(isHealthy()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Suite 3: data replay on reconnect
// ---------------------------------------------------------------------------
describe("Redis failover – data replay on reconnect", () => {
  beforeEach(async () => {
    vi.resetModules();
  });

  afterEach(async () => {
    const { closeRedis } = await import("../redis");
    await closeRedis();
    vi.restoreAllMocks();
  });

  it("mutations written in degraded mode are queued in pendingMutations", async () => {
    vi.doMock("ioredis", () => ({
      default: vi.fn().mockImplementation(() => makeMockRedis(true)),
    }));

    const { checkStartupHealth, cacheSet, cacheDel } = await import("../redis");
    const { pendingMutations } = await import("../redis/client");

    await checkStartupHealth(300);

    await cacheSet("key-a", "value-a", 60);
    await cacheSet("key-b", "value-b");
    await cacheDel("key-a");

    // Three operations in degraded mode should all be tracked.
    expect(pendingMutations.length).toBeGreaterThanOrEqual(3);
    expect(pendingMutations.some((m) => m.key === "key-a" && m.op === "set")).toBe(true);
    expect(pendingMutations.some((m) => m.key === "key-b" && m.op === "set")).toBe(true);
    expect(pendingMutations.some((m) => m.key === "key-a" && m.op === "del")).toBe(true);
  });

  it("replay applies pending set mutations to Redis when it reconnects", async () => {
    let pingSucceeds = false;
    const redisMock = makeMockRedis(false);
    redisMock.ping = vi.fn(async () => {
      if (!pingSucceeds) throw new Error("ECONNREFUSED");
      return "PONG";
    });

    vi.doMock("ioredis", () => ({
      default: vi.fn().mockImplementation(() => redisMock),
    }));

    const { checkStartupHealth, cacheSet, getStatus } = await import("../redis");
    const { pendingMutations, replayPendingMutations } = await import(
      "../redis/client"
    ) as typeof import("../redis/client") & {
      replayPendingMutations?: (r: unknown) => Promise<void>;
    };

    // Start in degraded mode.
    await checkStartupHealth(300);
    expect(getStatus()).toBe("degraded");

    // Write while degraded.
    await cacheSet("session-key", "session-data", 3600);
    expect(pendingMutations.length).toBeGreaterThan(0);

    // Simulate Redis coming back.
    pingSucceeds = true;
    await checkStartupHealth(300);
    expect(getStatus()).toBe("connected");

    // The pending mutations should have been drained.
    expect(pendingMutations.length).toBe(0);

    // The value should now be in the Redis mock store.
    const stored = redisMock._store.get("session-key");
    expect(stored).toBe("session-data");
  });

  it("pendingMutations is empty after a clean reconnect with no degraded writes", async () => {
    let available = false;
    const redisMock = makeMockRedis(false);
    redisMock.ping = vi.fn(async () => {
      if (!available) throw new Error("ECONNREFUSED");
      return "PONG";
    });

    vi.doMock("ioredis", () => ({
      default: vi.fn().mockImplementation(() => redisMock),
    }));

    const { checkStartupHealth } = await import("../redis");
    const { pendingMutations } = await import("../redis/client");

    await checkStartupHealth(300); // degraded, no writes

    available = true;
    await checkStartupHealth(300); // reconnect

    // No mutations were queued, so the queue remains empty.
    expect(pendingMutations.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Suite 4: no unhandled rejections mid-request
// ---------------------------------------------------------------------------
describe("Redis failover – no unhandled rejections during failures", () => {
  beforeEach(async () => {
    vi.resetModules();
  });

  afterEach(async () => {
    const { closeRedis } = await import("../redis");
    await closeRedis();
    vi.restoreAllMocks();
  });

  it("cacheGet does not throw when Redis drops mid-request", async () => {
    vi.doMock("ioredis", () => ({
      default: vi.fn().mockImplementation(() => {
        const m = makeMockRedis(false);
        // Succeed once to pass startup, then fail.
        let calls = 0;
        m.ping = vi.fn(async () => {
          if (calls++ > 0) throw new Error("connection lost");
          return "PONG";
        });
        m.get = vi.fn(async () => {
          throw new Error("connection lost mid-request");
        });
        return m;
      }),
    }));

    const { checkStartupHealth, cacheGet } = await import("../redis");
    await checkStartupHealth(300);

    // Should not throw – falls back to in-memory.
    await expect(cacheGet("any-key")).resolves.toBeNull();
  });

  it("cacheSet does not throw when Redis drops mid-request", async () => {
    vi.doMock("ioredis", () => ({
      default: vi.fn().mockImplementation(() => {
        const m = makeMockRedis(false);
        m.set = vi.fn(async () => {
          throw new Error("connection lost mid-write");
        });
        return m;
      }),
    }));

    const { checkStartupHealth, cacheSet } = await import("../redis");
    await checkStartupHealth(300);

    await expect(cacheSet("k", "v", 60)).resolves.toBe(true);
  });
});
