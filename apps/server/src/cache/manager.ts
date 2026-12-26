import type { CacheEntryType } from "../ai/types";
import { cacheSet, cacheGet, cacheDel, scanKeys, acquireLock } from "../redis";
import { PROMPT_VERSION_HASH } from "../ai/prompts";
import { config } from "../config";
import { cacheHitsTotal, cacheMissesTotal } from "../metrics";

// ---------------------------------------------------------------------------
// Key schema: grat:cache:{type}:{promptVersion}:{fingerprint}
// ---------------------------------------------------------------------------

export type CacheTtlTier = "hot" | "standard" | "immutable";

export interface CacheSetOptions {
  tags?: string[];
  ttlTier?: CacheTtlTier;
}

function cacheKey(
  type: CacheEntryType,
  fingerprint: string,
  tags: string[] = [],
): string {
  const base = `grat:cache:${type}:${PROMPT_VERSION_HASH}:${fingerprint}`;
  if (tags.length === 0) return base;
  const normalized = [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))].sort();
  return `${base}:tags:${normalized.map(encodeURIComponent).join(",")}`;
}

/**
 * Derive a partial key pattern that matches all prompt-versions for a given
 * type + fingerprint.  Used for version-independent invalidation.
 */
function allVersionsPattern(type: CacheEntryType, fingerprint: string): string {
  return `grat:cache:${type}:*:${fingerprint}`;
}

// ---------------------------------------------------------------------------
// TTL resolution
// ---------------------------------------------------------------------------
function ttlFor(
  type: CacheEntryType,
  ttlTier: CacheTtlTier = "standard",
): number | undefined {
  if (ttlTier === "immutable") return undefined;
  if (ttlTier === "hot") return config.cache.hotTtl;
  switch (type) {
    case "decode":
    case "explain":
      return config.cache.decodeTtl;
    case "profile":
      return config.cache.profileTtl;
    default:
      return config.cache.decodeTtl;
  }
}

// ---------------------------------------------------------------------------
// Stats tracking
// ---------------------------------------------------------------------------
export interface CacheStats {
  hits: number;
  misses: number;
  sets: number;
  invalidations: number;
  /** Requests that waited on an in-flight compute instead of duplicating it. */
  stampedesAvoided: number;
}

let stats: CacheStats = {
  hits: 0,
  misses: 0,
  sets: 0,
  invalidations: 0,
  stampedesAvoided: 0,
};

export function getCacheStats(): CacheStats {
  return { ...stats };
}

export function getHitMissRatio(): { ratio: number; hits: number; misses: number } {
  const total = stats.hits + stats.misses;
  const ratio = total === 0 ? 0 : Number((stats.hits / total).toFixed(4));
  return { ratio, hits: stats.hits, misses: stats.misses };
}

function logCacheRatio() {
  const { ratio, hits, misses } = getHitMissRatio();
  import("../logger").then(({ logger }) => {
    logger.debug("Cache hit/miss stats", { ratio, hits, misses });
  }).catch(() => {});
}

export function resetCacheStats(): void {
  stats = {
    hits: 0,
    misses: 0,
    sets: 0,
    invalidations: 0,
    stampedesAvoided: 0,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Store a value in the cache with the appropriate TTL and prompt-version tag.
 */
export async function setCache(
  type: CacheEntryType,
  fingerprint: string,
  value: string,
  options: CacheSetOptions = {},
): Promise<void> {
  const key = cacheKey(type, fingerprint, options.tags);
  const ttl = ttlFor(type, options.ttlTier);
  if (ttl === undefined) {
    await cacheSet(key, value);
  } else {
    await cacheSet(key, value, ttl);
  }
  stats.sets++;
}

/**
 * Retrieve a cached value. Returns `null` on miss (including version mismatch).
 */
export async function getCache(
  type: CacheEntryType,
  fingerprint: string,
): Promise<string | null> {
  const key = cacheKey(type, fingerprint);
  let result = await cacheGet(key);
  if (result === null) {
    const keys = await scanKeys(
      `grat:cache:${type}:${PROMPT_VERSION_HASH}:${fingerprint}:tags:*`,
    );
    if (keys.length > 0) result = await cacheGet(keys[0]);
  }
  if (result !== null) {
    stats.hits++;
    cacheHitsTotal.inc();
  } else {
    stats.misses++;
    cacheMissesTotal.inc();
  }
  logCacheRatio();
  return result;
}

export async function invalidateByTag(tag: string): Promise<number> {
  const wanted = encodeURIComponent(tag.trim());
  if (!wanted) return 0;
  const keys = await scanKeys("grat:cache:*:*:*:tags:*");
  const tagged = keys.filter((key) => {
    const suffix = key.slice(key.lastIndexOf(":tags:") + ":tags:".length);
    return suffix.split(",").includes(wanted);
  });
  if (tagged.length === 0) return 0;
  const count = await cacheDel(...tagged);
  stats.invalidations += count;
  return count;
}

/**
 * Manually invalidate an entry directly by exact cache key.
 */
export async function invalidateByKey(key: string): Promise<boolean> {
  const count = await cacheDel(key);
  if (count > 0) {
    stats.invalidations += count;
    return true;
  }
  return false;
}

/**
 * Manually invalidate an entry by type and fingerprint.
 */
export async function invalidateKey(
  type: CacheEntryType,
  fingerprint: string,
): Promise<boolean> {
  const key = cacheKey(type, fingerprint);
  return invalidateByKey(key);
}

/**
 * Invalidate all cached entries for a specific transaction hash.
 *
 * Because we fingerprint on `txHash + network + requestType`, we need to scan
 * for keys matching the txHash across all types. This is intentionally broad.
 */
export async function invalidateByTxHash(txHash: string): Promise<number> {
  const pattern = `grat:cache:*:*:*${txHash.toLowerCase()}*`;
  const keys = await scanKeys(pattern);
  if (keys.length === 0) return 0;
  const count = await cacheDel(...keys);
  stats.invalidations += count;
  return count;
}

/**
 * Invalidate a specific cache entry across all prompt versions.
 */
export async function invalidateEntry(
  type: CacheEntryType,
  fingerprint: string,
): Promise<number> {
  const pattern = allVersionsPattern(type, fingerprint);
  const keys = await scanKeys(pattern);
  if (keys.length === 0) return 0;
  const count = await cacheDel(...keys);
  stats.invalidations += count;
  return count;
}

/**
 * Clear all cached entries of a given type.
 */
export async function clearByType(type: CacheEntryType): Promise<number> {
  const pattern = `grat:cache:${type}:*`;
  const keys = await scanKeys(pattern);
  if (keys.length === 0) return 0;
  const count = await cacheDel(...keys);
  stats.invalidations += count;
  return count;
}

/**
 * Clear the entire AI cache.
 */
export async function clearAll(): Promise<number> {
  const pattern = "grat:cache:*";
  const keys = await scanKeys(pattern);
  if (keys.length === 0) return 0;
  const count = await cacheDel(...keys);
  stats.invalidations += count;
  return count;
}

// ---------------------------------------------------------------------------
// Stampede protection (single-flight compute)
// ---------------------------------------------------------------------------

/** How long a losing racer waits for the winner's cached value (ms). */
const SINGLE_FLIGHT_WAIT_MS = 2_000;
const SINGLE_FLIGHT_POLL_MS = 50;

/**
 * Read-through helper with single-flight semantics.
 *
 * - Cache hit → return the cached value immediately.
 * - Cache miss → try to take a short-lived compute lock.  The lock winner
 *   runs `compute`, stores the result, and releases the lock.  Losers poll
 *   the cache for the winner's value instead of duplicating the work.
 */
export async function getOrFetchWithLock(
  type: CacheEntryType,
  fingerprint: string,
  compute: () => Promise<string>,
): Promise<string> {
  const cached = await getCache(type, fingerprint);
  if (cached !== null) {
    return cached;
  }

  const lockKey = `grat:cache:lock:${type}:${PROMPT_VERSION_HASH}:${fingerprint}`;
  const lockValue = `${type}:${fingerprint}:${Date.now()}`;
  const acquired = await acquireLock(lockKey, lockValue, SINGLE_FLIGHT_WAIT_MS);

  if (!acquired) {
    stats.stampedesAvoided++;
    const deadline = Date.now() + SINGLE_FLIGHT_WAIT_MS;
    while (Date.now() < deadline) {
      const winnerValue = await cacheGet(cacheKey(type, fingerprint));
      if (winnerValue !== null) {
        stats.hits++;
        cacheHitsTotal.inc();
        return winnerValue;
      }
      await new Promise((resolve) => setTimeout(resolve, SINGLE_FLIGHT_POLL_MS));
    }
    // No winner showed up in time — fall through and compute ourselves.
  }

  try {
    const value = await compute();
    await setCache(type, fingerprint, value);
    return value;
  } finally {
    await cacheDel(lockKey);
  }
}

