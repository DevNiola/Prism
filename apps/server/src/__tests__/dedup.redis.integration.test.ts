/**
 * Real-Redis integration tests for the dedup module.
 *
 * These tests run only when REDIS_INTEGRATION=true is set, which is provided
 * by the `test` Docker Compose profile (redis-test service on port 6380).
 *
 * Skip gracefully in unit-test runs (no profile available).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";

const RUN = process.env.REDIS_INTEGRATION === "true";

describe.skipIf(!RUN)("Dedup — real Redis integration", () => {
  // Dynamic import so the module only loads (and connects) when RUN is true.
  let tryAcquire: Awaited<ReturnType<typeof import("../dedup")>>["tryAcquire"];
  let publishResult: Awaited<ReturnType<typeof import("../dedup")>>["publishResult"];
  let waitForResult: Awaited<ReturnType<typeof import("../dedup")>>["waitForResult"];
  let fingerprint: Awaited<ReturnType<typeof import("../dedup")>>["fingerprint"];
  let redisClient: { quit: () => Promise<void> };

  beforeAll(async () => {
    // Point at the redis-test container exposed on 6380.
    process.env.REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6380";
    const dedup = await import("../dedup");
    tryAcquire = dedup.tryAcquire;
    publishResult = dedup.publishResult;
    waitForResult = dedup.waitForResult;
    fingerprint = dedup.fingerprint;

    // Import the redis module to get the client for cleanup.
    const redisModule = await import("../redis");
    redisClient = (redisModule as unknown as { client: { quit: () => Promise<void> } }).client;
  });

  afterAll(async () => {
    await redisClient?.quit().catch(() => {});
  });

  it("exactly one of two concurrent callers acquires the lock against real Redis", async () => {
    const fp = fingerprint("0xredis-test-1", "testnet", "explain");
    const [r1, r2] = await Promise.all([tryAcquire(fp), tryAcquire(fp)]);
    const acquired = [r1, r2].filter((r) => r.acquired);
    expect(acquired).toHaveLength(1);
  });

  it("follower receives result published to real Redis", async () => {
    const fp = fingerprint("0xredis-test-2", "testnet", "explain");
    const payload = JSON.stringify({ summary: "real redis result" });

    const leader = await tryAcquire(fp);
    expect(leader.acquired).toBe(true);

    await publishResult(fp, payload);

    // A second caller should coalesce.
    const follower = await tryAcquire(fp);
    expect(follower.acquired).toBe(false);
    const result = await waitForResult(fp, 50);
    expect(result).toBe(payload);
  });
});
