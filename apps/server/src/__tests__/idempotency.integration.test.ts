/**
 * Integration tests for Idempotency-Key handling on POST /api/replay.
 *
 * Covers:
 * - Duplicate submissions returning the stored first result while enqueueing
 *   only a single replay job
 * - In-flight conflict handling returning 202 Accepted for concurrent retries
 * - Cleanup on enqueue failure so subsequent retries succeed
 * - TTL expiry allowing fresh submissions after the record expires
 * - Key scoping by (network, txHash) enabling safe key reuse across networks
 * - Idempotency-Key header validation in middleware
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

// ---------------------------------------------------------------------------
// Shared in-memory Redis emulation with millisecond TTL precision
// ---------------------------------------------------------------------------
interface StoreEntry {
  value: string;
  expiresAt: number;
}

const sharedStore = new Map<string, StoreEntry>();

function isExpired(entry: StoreEntry): boolean {
  return Date.now() > entry.expiresAt;
}

vi.mock("../redis", () => ({
  acquireLock: vi.fn(async (key: string, value: string, ttlMs: number) => {
    const existing = sharedStore.get(key);
    if (existing && !isExpired(existing)) {
      return false;
    }
    sharedStore.set(key, { value, expiresAt: Date.now() + ttlMs });
    return true;
  }),
  cacheGet: vi.fn(async (key: string) => {
    const entry = sharedStore.get(key);
    if (!entry) return null;
    if (isExpired(entry)) {
      sharedStore.delete(key);
      return null;
    }
    return entry.value;
  }),
  cacheSet: vi.fn(async (key: string, value: string, ttlSeconds?: number) => {
    sharedStore.set(key, {
      value,
      expiresAt: Date.now() + (ttlSeconds ?? 3600) * 1000,
    });
    return true;
  }),
  cacheDel: vi.fn(async (...keys: string[]) => {
    let count = 0;
    for (const k of keys) {
      if (sharedStore.delete(k)) count++;
    }
    return count;
  }),
  incrBy: vi.fn(async (key: string, amount: number) => {
    const existing = sharedStore.get(key);
    const current = existing && !isExpired(existing) ? Number(existing.value) : 0;
    const next = current + amount;
    sharedStore.set(key, {
      value: String(next),
      expiresAt: existing?.expiresAt ?? Date.now() + 60_000,
    });
    return next;
  }),
  setExpiry: vi.fn(async (key: string, ttlSeconds: number) => {
    const existing = sharedStore.get(key);
    if (existing) {
      sharedStore.set(key, {
        value: existing.value,
        expiresAt: Date.now() + ttlSeconds * 1000,
      });
    }
  }),
  scanKeys: vi.fn(async () => []),
}));

// ---------------------------------------------------------------------------
// Mock config with generous rate limit so tests never hit 429
// ---------------------------------------------------------------------------
vi.mock("../config", () => ({
  config: {
    port: 3001,
    redisUrl: "redis://localhost:6379",
    cache: {
      decodeTtl: 300,
      profileTtl: 3600,
      dedupWindowMs: 10_000,
    },
    rateLimit: {
      replayLimit: 100,
      defaultLimit: 100,
      windowSec: 60,
    },
  },
}));

// ---------------------------------------------------------------------------
// Mock replayQueue to track job enqueue counts and allow controlled latency
// ---------------------------------------------------------------------------
let jobCounter = 0;
const addJobMock = vi.fn(async () => {
  jobCounter += 1;
  return { id: `job-${jobCounter}` };
});
const getJobMock = vi.fn(async () => null);

vi.mock("../workers/queue", () => ({
  replayQueue: {
    add: addJobMock,
    getJob: getJobMock,
  },
}));

const { replayRoutes } = await import("../routes/replay");
const {
  scopeIdempotencyKey,
  idempotencyRecordKey,
  validateIdempotencyKey,
} = await import("../dedup");

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------
const TX_HASH_A = "a".repeat(64);
const TX_HASH_B = "b".repeat(64);

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.register(replayRoutes, { prefix: "/api" });
  await app.ready();
  return app;
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------
describe("POST /api/replay — Idempotency-Key integration", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    sharedStore.clear();
    jobCounter = 0;
    addJobMock.mockReset();
    addJobMock.mockImplementation(async () => {
      jobCounter += 1;
      return { id: `job-${jobCounter}` };
    });
  });

  describe("Header validation", () => {
    it("allows replay submission when Idempotency-Key header is omitted", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/replay",
        payload: { txHash: TX_HASH_A, network: "testnet" },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        status: "queued",
        jobId: "job-1",
        txHash: TX_HASH_A,
        network: "testnet",
      });
      expect(addJobMock).toHaveBeenCalledTimes(1);
    });

    it("rejects empty Idempotency-Key header with 400", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": "   " },
        payload: { txHash: TX_HASH_A, network: "testnet" },
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe("INVALID_IDEMPOTENCY_KEY");
      expect(addJobMock).not.toHaveBeenCalled();
    });

    it("rejects overly long Idempotency-Key header with 400", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": "k".repeat(129) },
        payload: { txHash: TX_HASH_A, network: "testnet" },
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe("INVALID_IDEMPOTENCY_KEY");
      expect(addJobMock).not.toHaveBeenCalled();
    });

    it("rejects Idempotency-Key header with disallowed characters", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": "bad key with spaces!" },
        payload: { txHash: TX_HASH_A, network: "testnet" },
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe("INVALID_IDEMPOTENCY_KEY");
      expect(addJobMock).not.toHaveBeenCalled();
    });

    it("rejects multiple Idempotency-Key header values", () => {
      const result = validateIdempotencyKey(["key-1", "key-2"]);
      expect(result.valid).toBe(false);
    });
  });

  describe("Duplicate submission deduplication", () => {
    it("reuses the first stored result and enqueues only one job for duplicate submissions", async () => {
      const first = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": "retry-key-001" },
        payload: { txHash: TX_HASH_A, network: "testnet" },
      });

      expect(first.statusCode).toBe(200);
      expect(first.headers["idempotency-key"]).toBe("retry-key-001");
      expect(first.headers["idempotency-replayed"]).toBe("false");
      const firstBody = first.json();
      expect(firstBody).toEqual({
        status: "queued",
        jobId: "job-1",
        txHash: TX_HASH_A,
        network: "testnet",
      });

      // Second submission with the same Idempotency-Key, network, and txHash
      const second = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": "retry-key-001" },
        payload: { txHash: TX_HASH_A, network: "testnet" },
      });

      expect(second.statusCode).toBe(200);
      expect(second.headers["idempotency-key"]).toBe("retry-key-001");
      expect(second.headers["idempotency-replayed"]).toBe("true");
      expect(second.json()).toEqual(firstBody);

      // Only one job must have been enqueued
      expect(addJobMock).toHaveBeenCalledTimes(1);
    });

    it("treats uppercase and lowercase txHash as the same scoped key", async () => {
      const upperTx = TX_HASH_A.toUpperCase();

      const first = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": "case-key-1" },
        payload: { txHash: upperTx, network: "mainnet" },
      });

      const second = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": "case-key-1" },
        payload: { txHash: TX_HASH_A, network: "mainnet" },
      });

      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      expect(second.headers["idempotency-replayed"]).toBe("true");
      expect(second.json().jobId).toBe(first.json().jobId);
      expect(addJobMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("In-flight conflict handling", () => {
    it("returns 202 Accepted when a duplicate arrives while the first submission is still in flight", async () => {
      let releaseFirstEnqueue!: () => void;
      const firstEnqueueEntered = new Promise<void>((resolve) => {
        addJobMock.mockImplementationOnce(async () => {
          resolve();
          await new Promise<void>((done) => {
            releaseFirstEnqueue = done;
          });
          jobCounter += 1;
          return { id: `job-${jobCounter}` };
        });
      });

      // Kick off first submission (pauses inside replayQueue.add)
      const firstPromise = app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": "inflight-key-1" },
        payload: { txHash: TX_HASH_A, network: "testnet" },
      });

      await firstEnqueueEntered;

      // Concurrent duplicate submission while first is in flight
      const conflictRes = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": "inflight-key-1" },
        payload: { txHash: TX_HASH_A, network: "testnet" },
      });

      expect(conflictRes.statusCode).toBe(202);
      expect(conflictRes.headers["idempotency-key"]).toBe("inflight-key-1");
      expect(conflictRes.headers["idempotency-status"]).toBe("in_flight");
      expect(conflictRes.json()).toMatchObject({
        status: "accepted",
        idempotencyStatus: "in_flight",
        txHash: TX_HASH_A,
        network: "testnet",
      });

      // Finish the first submission
      releaseFirstEnqueue();
      const firstRes = await firstPromise;
      expect(firstRes.statusCode).toBe(200);
      expect(firstRes.json().jobId).toBe("job-1");

      // Subsequent retry now receives the stored completed result
      const thirdRes = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": "inflight-key-1" },
        payload: { txHash: TX_HASH_A, network: "testnet" },
      });

      expect(thirdRes.statusCode).toBe(200);
      expect(thirdRes.headers["idempotency-replayed"]).toBe("true");
      expect(thirdRes.json()).toEqual(firstRes.json());
      expect(addJobMock).toHaveBeenCalledTimes(1);
    });

    it("releases the in-flight key if job enqueueing fails so a retry can succeed", async () => {
      addJobMock.mockRejectedValueOnce(new Error("Redis queue unavailable"));

      const failedRes = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": "retry-after-err" },
        payload: { txHash: TX_HASH_A, network: "testnet" },
      });
      expect(failedRes.statusCode).toBe(500);

      // Subsequent retry with the same key should acquire and succeed
      const retryRes = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": "retry-after-err" },
        payload: { txHash: TX_HASH_A, network: "testnet" },
      });

      expect(retryRes.statusCode).toBe(200);
      expect(retryRes.headers["idempotency-replayed"]).toBe("false");
      expect(retryRes.json().jobId).toBe("job-1");
      expect(addJobMock).toHaveBeenCalledTimes(2);
    });
  });

  describe("TTL expiry", () => {
    it("enqueues a fresh replay job once the stored idempotency record TTL expires", async () => {
      const key = "expiring-key-1";

      const first = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": key },
        payload: { txHash: TX_HASH_A, network: "testnet" },
      });
      expect(first.statusCode).toBe(200);
      expect(first.json().jobId).toBe("job-1");

      // Simulate Redis TTL expiry for this scoped record
      const scoped = scopeIdempotencyKey(key, "testnet", TX_HASH_A);
      const recordKey = idempotencyRecordKey(scoped);
      const entry = sharedStore.get(recordKey);
      expect(entry).toBeDefined();
      if (entry) {
        sharedStore.set(recordKey, {
          ...entry,
          expiresAt: Date.now() - 1000,
        });
      }

      // Resubmitting after TTL expiry enqueues a new job
      const afterExpiry = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": key },
        payload: { txHash: TX_HASH_A, network: "testnet" },
      });

      expect(afterExpiry.statusCode).toBe(200);
      expect(afterExpiry.headers["idempotency-replayed"]).toBe("false");
      expect(afterExpiry.json().jobId).toBe("job-2");
      expect(addJobMock).toHaveBeenCalledTimes(2);
    });
  });

  describe("Key scoping across networks and tx hashes", () => {
    it("allows reusing the same Idempotency-Key across different networks without collision", async () => {
      const sharedKey = "cross-network-key-1";

      const testnetRes = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": sharedKey },
        payload: { txHash: TX_HASH_A, network: "testnet" },
      });

      const mainnetRes = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": sharedKey },
        payload: { txHash: TX_HASH_A, network: "mainnet" },
      });

      expect(testnetRes.statusCode).toBe(200);
      expect(mainnetRes.statusCode).toBe(200);
      expect(testnetRes.headers["idempotency-replayed"]).toBe("false");
      expect(mainnetRes.headers["idempotency-replayed"]).toBe("false");
      expect(testnetRes.json().jobId).toBe("job-1");
      expect(mainnetRes.json().jobId).toBe("job-2");
      expect(addJobMock).toHaveBeenCalledTimes(2);

      // Replaying testnet returns job-1, replaying mainnet returns job-2
      const testnetReplay = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": sharedKey },
        payload: { txHash: TX_HASH_A, network: "testnet" },
      });
      const mainnetReplay = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": sharedKey },
        payload: { txHash: TX_HASH_A, network: "mainnet" },
      });

      expect(testnetReplay.headers["idempotency-replayed"]).toBe("true");
      expect(testnetReplay.json().jobId).toBe("job-1");
      expect(mainnetReplay.headers["idempotency-replayed"]).toBe("true");
      expect(mainnetReplay.json().jobId).toBe("job-2");
      expect(addJobMock).toHaveBeenCalledTimes(2);
    });

    it("scopes keys by txHash so different transactions with the same key enqueue separately", async () => {
      const sharedKey = "per-tx-scoped-key";

      const resA = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": sharedKey },
        payload: { txHash: TX_HASH_A, network: "testnet" },
      });

      const resB = await app.inject({
        method: "POST",
        url: "/api/replay",
        headers: { "idempotency-key": sharedKey },
        payload: { txHash: TX_HASH_B, network: "testnet" },
      });

      expect(resA.statusCode).toBe(200);
      expect(resB.statusCode).toBe(200);
      expect(resA.json().jobId).toBe("job-1");
      expect(resB.json().jobId).toBe("job-2");
      expect(addJobMock).toHaveBeenCalledTimes(2);
    });
  });
});
