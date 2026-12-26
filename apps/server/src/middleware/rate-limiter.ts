import type { FastifyRequest, FastifyReply } from "fastify";
import { getRedis } from "../redis/client";

// ---------------------------------------------------------------------------
// Route class definitions — group routes into quota buckets
// ---------------------------------------------------------------------------
export type RouteClass = "default" | "ai" | "replay" | "admin";

export interface QuotaConfig {
  /** Maximum requests allowed in the window. */
  limit: number;
  /** Window size in seconds. */
  windowSeconds: number;
}

export const DEFAULT_QUOTAS: Record<RouteClass, QuotaConfig> = {
  default: { limit: 100, windowSeconds: 60 },
  ai: { limit: 20, windowSeconds: 60 },
  replay: { limit: 50, windowSeconds: 60 },
  admin: { limit: 200, windowSeconds: 60 },
};

// ---------------------------------------------------------------------------
// In-memory fallback store (per-process, no cross-replica coordination)
// ---------------------------------------------------------------------------
interface MemoryBucket {
  timestamps: number[];
  windowSeconds: number;
}

const memoryStore = new Map<string, MemoryBucket>();

function memoryCheck(
  key: string,
  quota: QuotaConfig,
  nowMs: number,
): { allowed: boolean; remaining: number; resetAt: number } {
  const windowMs = quota.windowSeconds * 1000;
  const cutoff = nowMs - windowMs;

  let bucket = memoryStore.get(key);
  if (!bucket) {
    bucket = { timestamps: [], windowSeconds: quota.windowSeconds };
    memoryStore.set(key, bucket);
  }

  // Evict expired timestamps
  bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);

  const count = bucket.timestamps.length;
  const resetAt = Math.ceil((nowMs + windowMs) / 1000);

  if (count >= quota.limit) {
    return { allowed: false, remaining: 0, resetAt };
  }

  bucket.timestamps.push(nowMs);
  return { allowed: true, remaining: quota.limit - count - 1, resetAt };
}

// ---------------------------------------------------------------------------
// Redis sliding-window check using sorted sets
// ---------------------------------------------------------------------------
const RATE_LIMIT_PREFIX = "grat:rl:";

async function redisCheck(
  key: string,
  quota: QuotaConfig,
  nowMs: number,
): Promise<{ allowed: boolean; remaining: number; resetAt: number }> {
  const redis = getRedis();
  const redisKey = `${RATE_LIMIT_PREFIX}${key}`;
  const windowMs = quota.windowSeconds * 1000;
  const cutoff = nowMs - windowMs;
  const resetAt = Math.ceil((nowMs + windowMs) / 1000);

  // Lua script: atomic sliding window check-and-increment
  const script = `
    local key = KEYS[1]
    local now = tonumber(ARGV[1])
    local cutoff = tonumber(ARGV[2])
    local limit = tonumber(ARGV[3])
    local window_ms = tonumber(ARGV[4])

    -- Remove expired entries
    redis.call('ZREMRANGEBYSCORE', key, '-inf', cutoff)

    -- Count current entries in window
    local count = redis.call('ZCARD', key)

    if count >= limit then
      return {0, 0}
    end

    -- Add current timestamp as both score and member (unique by appending random suffix)
    local member = now .. ':' .. math.random(1, 1000000)
    redis.call('ZADD', key, now, member)
    redis.call('PEXPIRE', key, window_ms)

    local remaining = limit - count - 1
    return {1, remaining}
  `;

  const result = (await redis.eval(
    script,
    1,
    redisKey,
    nowMs.toString(),
    cutoff.toString(),
    quota.limit.toString(),
    windowMs.toString(),
  )) as [number, number];

  return {
    allowed: result[0] === 1,
    remaining: result[1],
    resetAt,
  };
}

// ---------------------------------------------------------------------------
// Route class resolver
// ---------------------------------------------------------------------------
export function resolveRouteClass(url: string): RouteClass {
  if (url.startsWith("/api/ai")) return "ai";
  if (url.startsWith("/api/replay")) return "replay";
  if (url.startsWith("/admin")) return "admin";
  return "default";
}

// ---------------------------------------------------------------------------
// API key extractor
// ---------------------------------------------------------------------------
export function extractApiKey(request: FastifyRequest): string {
  const header = request.headers["x-api-key"];
  if (typeof header === "string" && header.length > 0) return header;
  // Fall back to IP address for unauthenticated requests
  return request.ip || "anonymous";
}

// ---------------------------------------------------------------------------
// Core rate-limit check (exported for testing)
// ---------------------------------------------------------------------------
export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number; // Unix timestamp (seconds)
  usedFallback: boolean;
}

export async function checkRateLimit(
  apiKey: string,
  routeClass: RouteClass,
  quotas: Record<RouteClass, QuotaConfig> = DEFAULT_QUOTAS,
  nowMs: number = Date.now(),
): Promise<RateLimitResult> {
  const quota = quotas[routeClass];
  const key = `${apiKey}:${routeClass}`;

  // Try Redis first
  try {
    const result = await redisCheck(key, quota, nowMs);
    return {
      allowed: result.allowed,
      limit: quota.limit,
      remaining: result.remaining,
      resetAt: result.resetAt,
      usedFallback: false,
    };
  } catch {
    // Redis unavailable — degrade to in-memory limiting
    const result = memoryCheck(key, quota, nowMs);
    return {
      allowed: result.allowed,
      limit: quota.limit,
      remaining: result.remaining,
      resetAt: result.resetAt,
      usedFallback: true,
    };
  }
}

// ---------------------------------------------------------------------------
// Fastify middleware hook
// ---------------------------------------------------------------------------
export async function rateLimiterMiddleware(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const apiKey = extractApiKey(request);
  const routeClass = resolveRouteClass(request.url);

  const result = await checkRateLimit(apiKey, routeClass);

  // Always attach standard headers
  reply.header("X-RateLimit-Limit", result.limit);
  reply.header("X-RateLimit-Remaining", result.remaining);
  reply.header("X-RateLimit-Reset", result.resetAt);

  if (!result.allowed) {
    const retryAfter = result.resetAt - Math.floor(Date.now() / 1000);
    reply.header("Retry-After", retryAfter);

    await reply.status(429).send({
      error: "Too Many Requests",
      message: `Rate limit exceeded. You may retry after ${retryAfter} seconds.`,
      limit: result.limit,
      remaining: 0,
      reset_at: new Date(result.resetAt * 1000).toISOString(),
      retry_after_seconds: retryAfter,
    });
  }
}
