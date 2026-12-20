import Redis from "ioredis";
import { config } from "../config";
import { logger } from "../logger";

// ---------------------------------------------------------------------------
// Public status types
// ---------------------------------------------------------------------------

export type CircuitBreakerState = "CLOSED" | "OPEN" | "HALF_OPEN";
export type RedisStatus = "connected" | "degraded" | "disconnected";

// ---------------------------------------------------------------------------
// In-Memory Fallback Cache (used when Redis circuit breaker is OPEN or
// when the server starts in degraded mode)
// ---------------------------------------------------------------------------

interface CacheItem {
  value: string;
  expiresAt?: number;
}

// Exported so the replay-on-reconnect path can iterate pending mutations.
export const inMemoryStore = new Map<string, CacheItem>();

// Mutations written to in-memory while in degraded mode, in insertion order.
// Each entry carries enough information to replay the write to Redis.
export interface PendingMutation {
  op: "set" | "del";
  key: string;
  value?: string;
  ttlSeconds?: number;
}

export const pendingMutations: PendingMutation[] = [];

export function inMemoryGet(key: string): string | null {
  const item = inMemoryStore.get(key);
  if (!item) return null;
  if (item.expiresAt && item.expiresAt < Date.now()) {
    inMemoryStore.delete(key);
    return null;
  }
  return item.value;
}

export function inMemorySet(
  key: string,
  value: string,
  ttlSeconds?: number,
  trackMutation = false,
): boolean {
  const expiresAt =
    ttlSeconds && ttlSeconds > 0
      ? Date.now() + ttlSeconds * 1000
      : undefined;
  inMemoryStore.set(key, { value, expiresAt });
  if (trackMutation) {
    pendingMutations.push({ op: "set", key, value, ttlSeconds });
  }
  return true;
}

export function inMemoryDel(
  keys: string[],
  trackMutation = false,
): number {
  let count = 0;
  for (const k of keys) {
    if (inMemoryStore.delete(k)) count++;
  }
  if (trackMutation && keys.length > 0) {
    for (const key of keys) {
      pendingMutations.push({ op: "del", key });
    }
  }
  return count;
}

// ---------------------------------------------------------------------------
// Circuit Breaker State & Logic
// ---------------------------------------------------------------------------

const MAX_CONSECUTIVE_FAILURES = 3;
const CIRCUIT_RESET_TIMEOUT_MS = 10_000;

let circuitState: CircuitBreakerState = "CLOSED";
let consecutiveFailures = 0;
let lastFailureTime = 0;
let instance: Redis | null = null;

// Overall health status, distinct from the circuit-breaker state.
// "connected"    – Redis is reachable and being used.
// "degraded"     – Redis is unreachable; in-memory fallback is active.
// "disconnected" – No Redis instance has been created yet.
let redisStatus: RedisStatus = "disconnected";

// Background health-check timer handle.
let healthCheckTimer: ReturnType<typeof setInterval> | null = null;

// ---------------------------------------------------------------------------
// Public status accessors (required by the acceptance criteria)
// ---------------------------------------------------------------------------

/** Returns true when Redis is reachable and the circuit is not OPEN. */
export function isHealthy(): boolean {
  return redisStatus === "connected";
}

/** Returns the current operational status of the Redis connection. */
export function getStatus(): RedisStatus {
  return redisStatus;
}

// ---------------------------------------------------------------------------
// Circuit breaker helpers
// ---------------------------------------------------------------------------

export function getCircuitBreakerState(): CircuitBreakerState {
  if (
    circuitState === "OPEN" &&
    Date.now() - lastFailureTime > CIRCUIT_RESET_TIMEOUT_MS
  ) {
    setCircuitState("HALF_OPEN");
  }
  return circuitState;
}

function setCircuitState(newState: CircuitBreakerState) {
  if (circuitState !== newState) {
    logger.info(
      `[CircuitBreaker] Redis circuit transition: ${circuitState} -> ${newState}`,
    );
    circuitState = newState;
  }
}

function recordSuccess() {
  consecutiveFailures = 0;
  if (circuitState === "HALF_OPEN") {
    setCircuitState("CLOSED");
  }
  if (redisStatus !== "connected") {
    logger.info("[Redis] Connection restored – switching back to Redis.");
    redisStatus = "connected";
  }
}

function recordFailure(error: unknown) {
  consecutiveFailures++;
  lastFailureTime = Date.now();
  logger.warn(
    `[CircuitBreaker] Redis failure #${consecutiveFailures} (${String(error)}). Circuit state: ${circuitState}`,
  );

  if (
    consecutiveFailures >= MAX_CONSECUTIVE_FAILURES &&
    circuitState !== "OPEN"
  ) {
    setCircuitState("OPEN");
    logger.warn(
      `[CircuitBreaker] Circuit OPEN after ${consecutiveFailures} consecutive failures – falling back to in-memory store.`,
    );
  }

  if (redisStatus === "connected") {
    redisStatus = "degraded";
    logger.warn(
      "[Redis] Degraded mode active – using in-memory fallback for all operations.",
    );
  }
}

// ---------------------------------------------------------------------------
// Startup health check with 5-second timeout
// ---------------------------------------------------------------------------

/**
 * Probe Redis at startup.  Resolves to true when the connection succeeds
 * within `timeoutMs` (default 5 000 ms), or false when it doesn't.
 * On failure the server switches to degraded mode immediately so callers
 * can start serving traffic with in-memory fallbacks.
 */
export async function checkStartupHealth(
  timeoutMs = 5_000,
): Promise<boolean> {
  const redis = getRedis();

  const result = await Promise.race<boolean>([
    redis
      .ping()
      .then(() => {
        recordSuccess();
        return true;
      })
      .catch((err: unknown) => {
        recordFailure(err);
        return false;
      }),
    new Promise<boolean>((resolve) =>
      setTimeout(() => {
        logger.warn(
          `[Redis] Startup health check timed out after ${timeoutMs}ms – starting in degraded mode.`,
        );
        if (redisStatus !== "degraded") {
          redisStatus = "degraded";
        }
        resolve(false);
      }, timeoutMs),
    ),
  ]);

  return result;
}

// ---------------------------------------------------------------------------
// Background health check & reconnection with data replay
// ---------------------------------------------------------------------------

const HEALTH_CHECK_INTERVAL_MS = 30_000;

/**
 * Attempt to replay mutations that accumulated in the in-memory store while
 * the server was operating in degraded mode.
 *
 * Mutations are replayed in insertion order. Any entry that Redis rejects is
 * left in the in-memory store; replayed entries are removed from the pending
 * queue.
 */
async function replayPendingMutations(redis: Redis): Promise<void> {
  if (pendingMutations.length === 0) return;

  logger.info(
    `[Redis] Replaying ${pendingMutations.length} pending mutation(s) accumulated during degraded mode.`,
  );

  // Drain the queue – we process a snapshot so new writes during replay
  // don't get lost.
  const toReplay = pendingMutations.splice(0, pendingMutations.length);
  const failed: PendingMutation[] = [];

  for (const mutation of toReplay) {
    try {
      if (mutation.op === "set" && mutation.value !== undefined) {
        if (mutation.ttlSeconds && mutation.ttlSeconds > 0) {
          await redis.set(mutation.key, mutation.value, "EX", mutation.ttlSeconds);
        } else {
          await redis.set(mutation.key, mutation.value);
        }
      } else if (mutation.op === "del") {
        await redis.del(mutation.key);
      }
    } catch (err) {
      logger.warn(
        `[Redis] Failed to replay mutation for key "${mutation.key}": ${String(err)}`,
      );
      failed.push(mutation);
    }
  }

  if (failed.length > 0) {
    // Re-queue failed mutations so the next reconnect can retry them.
    pendingMutations.unshift(...failed);
    logger.warn(
      `[Redis] ${failed.length} mutation(s) could not be replayed and remain queued.`,
    );
  } else {
    logger.info("[Redis] All pending mutations replayed successfully.");
  }
}

/**
 * Run a single health-check probe.  When Redis recovers from a degraded state
 * pending mutations are replayed before normal traffic resumes.
 */
async function runHealthCheck(): Promise<void> {
  // If we are already healthy there is nothing to do.
  if (redisStatus === "connected" && circuitState === "CLOSED") return;

  try {
    const redis = getRedis();
    await redis.ping();
    const wasDown = redisStatus !== "connected";
    recordSuccess();

    if (wasDown) {
      await replayPendingMutations(redis);
    }
  } catch (err) {
    logger.warn(
      `[Redis] Periodic health check failed – still in degraded mode. (${String(err)})`,
    );
    if (redisStatus !== "degraded") {
      redisStatus = "degraded";
    }
  }
}

/**
 * Start the 30-second background health-check loop.
 * Safe to call multiple times – only one timer runs at a time.
 */
export function startHealthCheck(): void {
  if (healthCheckTimer !== null) return;
  healthCheckTimer = setInterval(() => {
    runHealthCheck().catch((err: unknown) => {
      logger.warn(`[Redis] Unhandled error in health check: ${String(err)}`);
    });
  }, HEALTH_CHECK_INTERVAL_MS);

  // Prevent the timer from keeping the Node.js event loop alive during tests.
  if (typeof healthCheckTimer.unref === "function") {
    healthCheckTimer.unref();
  }
}

/**
 * Stop the background health-check loop (used during graceful shutdown and
 * in tests).
 */
export function stopHealthCheck(): void {
  if (healthCheckTimer !== null) {
    clearInterval(healthCheckTimer);
    healthCheckTimer = null;
  }
}

// ---------------------------------------------------------------------------
// Redis singleton
// ---------------------------------------------------------------------------

/**
 * Returns the singleton Redis client with exponential-backoff retry.
 */
export function getRedis(): Redis {
  if (!instance) {
    instance = new Redis(config.redisUrl, {
      maxRetriesPerRequest: 2,
      lazyConnect: false,
      retryStrategy(times) {
        const delay = Math.min(times * 200, 3_000);
        logger.info(`[Redis] Reconnect attempt #${times} in ${delay}ms…`);
        return delay;
      },
    });

    instance.on("connect", () => {
      logger.info("[Redis] Connected to Redis successfully.");
      recordSuccess();
    });

    instance.on("error", (err) => {
      recordFailure(err);
    });

    // Mark as disconnected until the first successful connect event.
    if (redisStatus === "disconnected") {
      redisStatus = "disconnected";
    }
  }
  return instance;
}

/**
 * Gracefully close the Redis connection (for tests / shutdown).
 */
export async function closeRedis(): Promise<void> {
  stopHealthCheck();
  if (instance) {
    try {
      await instance.quit();
    } catch {
      instance.disconnect();
    }
    instance = null;
  }
  inMemoryStore.clear();
  pendingMutations.length = 0;
  redisStatus = "disconnected";
  circuitState = "CLOSED";
  consecutiveFailures = 0;
}

// ---------------------------------------------------------------------------
// Typed helper functions with Circuit Breaker & In-Memory Fallback
// ---------------------------------------------------------------------------

export async function cacheSet(
  key: string,
  value: string,
  ttlSeconds?: number,
): Promise<boolean> {
  const inDegradedMode = getCircuitBreakerState() === "OPEN";
  if (inDegradedMode) {
    return inMemorySet(key, value, ttlSeconds, true);
  }

  try {
    const redis = getRedis();
    if (ttlSeconds && ttlSeconds > 0) {
      const result = await redis.set(key, value, "EX", ttlSeconds);
      recordSuccess();
      return result === "OK";
    }
    const result = await redis.set(key, value);
    recordSuccess();
    return result === "OK";
  } catch (err) {
    recordFailure(err);
    return inMemorySet(key, value, ttlSeconds, true);
  }
}

export async function cacheGet(key: string): Promise<string | null> {
  if (getCircuitBreakerState() === "OPEN") {
    return inMemoryGet(key);
  }

  try {
    const val = await getRedis().get(key);
    recordSuccess();
    return val;
  } catch (err) {
    recordFailure(err);
    return inMemoryGet(key);
  }
}

export async function cacheDel(...keys: string[]): Promise<number> {
  if (keys.length === 0) return 0;

  if (getCircuitBreakerState() === "OPEN") {
    return inMemoryDel(keys, true);
  }

  try {
    const count = await getRedis().del(...keys);
    inMemoryDel(keys);
    recordSuccess();
    return count;
  } catch (err) {
    recordFailure(err);
    return inMemoryDel(keys, true);
  }
}

export async function acquireLock(
  key: string,
  value: string,
  ttlMs: number,
): Promise<boolean> {
  if (getCircuitBreakerState() === "OPEN") {
    const existing = inMemoryGet(key);
    if (existing !== null) return false;
    inMemorySet(key, value, Math.ceil(ttlMs / 1000), true);
    return true;
  }

  try {
    const result = await getRedis().set(key, value, "PX", ttlMs, "NX");
    recordSuccess();
    return result === "OK";
  } catch (err) {
    recordFailure(err);
    const existing = inMemoryGet(key);
    if (existing !== null) return false;
    inMemorySet(key, value, Math.ceil(ttlMs / 1000), true);
    return true;
  }
}

export async function incrBy(key: string, amount: number): Promise<number> {
  if (getCircuitBreakerState() === "OPEN") {
    const current = Number(inMemoryGet(key) || 0);
    const next = current + amount;
    inMemorySet(key, String(next), undefined, true);
    return next;
  }

  try {
    const result = await getRedis().incrby(key, amount);
    recordSuccess();
    return result;
  } catch (err) {
    recordFailure(err);
    const current = Number(inMemoryGet(key) || 0);
    const next = current + amount;
    inMemorySet(key, String(next), undefined, true);
    return next;
  }
}

export async function decrBy(key: string, amount: number): Promise<number> {
  return incrBy(key, -amount);
}

export async function getNumber(key: string): Promise<number> {
  const val = await cacheGet(key);
  return val ? Number(val) : 0;
}

export async function setExpiry(key: string, ttlSeconds: number): Promise<void> {
  if (getCircuitBreakerState() === "OPEN") {
    const existing = inMemoryGet(key);
    if (existing !== null) inMemorySet(key, existing, ttlSeconds, true);
    return;
  }

  try {
    await getRedis().expire(key, ttlSeconds);
    recordSuccess();
  } catch (err) {
    recordFailure(err);
    const existing = inMemoryGet(key);
    if (existing !== null) inMemorySet(key, existing, ttlSeconds, true);
  }
}

export async function getExpiry(key: string): Promise<number> {
  if (getCircuitBreakerState() === "OPEN") {
    const entry = inMemoryStore.get(key);
    if (!entry || !entry.expiresAt) return -1;
    return Math.max(0, Math.ceil((entry.expiresAt - Date.now()) / 1000));
  }

  try {
    const ttl = await getRedis().ttl(key);
    recordSuccess();
    return ttl;
  } catch (err) {
    recordFailure(err);
    const entry = inMemoryStore.get(key);
    if (!entry || !entry.expiresAt) return -1;
    return Math.max(0, Math.ceil((entry.expiresAt - Date.now()) / 1000));
  }
}

export async function scanKeys(pattern: string): Promise<string[]> {
  if (getCircuitBreakerState() === "OPEN") {
    const regex = new RegExp("^" + pattern.replace(/\*/g, ".*") + "$");
    const matched: string[] = [];
    for (const k of inMemoryStore.keys()) {
      if (regex.test(k) && inMemoryGet(k) !== null) {
        matched.push(k);
      }
    }
    return matched;
  }

  try {
    const redis = getRedis();
    const keys: string[] = [];
    let cursor = "0";

    do {
      const [nextCursor, batch] = await redis.scan(
        cursor,
        "MATCH",
        pattern,
        "COUNT",
        200,
      );
      cursor = nextCursor;
      keys.push(...batch);
    } while (cursor !== "0");

    recordSuccess();
    return keys;
  } catch (err) {
    recordFailure(err);
    const regex = new RegExp("^" + pattern.replace(/\*/g, ".*") + "$");
    const matched: string[] = [];
    for (const k of inMemoryStore.keys()) {
      if (regex.test(k) && inMemoryGet(k) !== null) {
        matched.push(k);
      }
    }
    return matched;
  }
}
