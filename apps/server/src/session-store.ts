import { randomBytes } from "crypto";
import { cacheGet, cacheSet, cacheDel, setExpiry } from "./redis";
import { logger } from "./logger";

/** How long (seconds) a session stays alive without a heartbeat. */
const SESSION_TTL_SECONDS = 3600; // 1 hour

export interface SessionMeta {
  /** Opaque unique identifier for this debug session. */
  sessionId: string;
  /** Short-lived bearer token the CLI uses to prove ownership. */
  token: string;
  /** Transaction hash being debugged. */
  txHash: string;
  /** Stellar network the session targets. */
  network: string;
  /** Full WebSocket URL the frontend should connect to for the live trace stream. */
  wsUrl: string;
  /** ISO timestamp of when the session was created. */
  createdAt: string;
  /** ISO timestamp of the most recent heartbeat / state update. */
  updatedAt: string;
  /** Snapshot of the latest trace state pushed by the CLI (partial – streamed incrementally over WS). */
  traceSnapshot: TraceSnapshot | null;
}

export interface TraceSnapshot {
  ledger_sequence: number;
  nodes: unknown[];
  resource_profile: ResourceProfile | null;
  state_diff: StateDiffEntry[];
  completed: boolean;
  error?: string;
}

interface ResourceProfile {
  cpu_used: number;
  memory_used: number;
  cpu_limit: number;
  memory_limit: number;
  read_bytes?: number;
  read_limit?: number;
  write_bytes?: number;
  write_limit?: number;
}

interface StateDiffEntry {
  key: string;
  before?: string;
  after?: string;
  change_type: string;
}

function redisKey(sessionId: string): string {
  return `grat:session:${sessionId}`;
}

/**
 * SessionStore backed by the Redis cache helpers, which automatically fall
 * back to in-memory storage when Redis is unavailable (degraded mode).
 *
 * The `connect()` / `disconnect()` methods are kept for API compatibility with
 * the existing server bootstrap code, but they are now no-ops because the
 * cache helpers manage the Redis connection lifecycle themselves.
 */
export class SessionStore {
  // The redisUrl parameter is retained for API compatibility only; the actual
  // connection is managed by the shared Redis singleton in redis/client.ts.
  constructor(_redisUrl?: string) {}

  /** No-op — connection is managed by the Redis singleton. */
  async connect(): Promise<void> {
    logger.info("[SessionStore] Using shared Redis connection (with in-memory fallback).");
  }

  /** No-op — connection lifecycle is managed externally. */
  async disconnect(): Promise<void> {
    logger.info("[SessionStore] Disconnected (shared Redis connection).");
  }

  /**
   * Create a brand-new session and persist it.
   * Returns the full SessionMeta including the generated token.
   */
  async create(opts: {
    txHash: string;
    network: string;
    wsUrl: string;
  }): Promise<SessionMeta> {
    const sessionId = randomBytes(16).toString("hex");
    const token = randomBytes(32).toString("hex");
    const now = new Date().toISOString();

    const meta: SessionMeta = {
      sessionId,
      token,
      txHash: opts.txHash,
      network: opts.network,
      wsUrl: opts.wsUrl,
      createdAt: now,
      updatedAt: now,
      traceSnapshot: null,
    };

    await cacheSet(redisKey(sessionId), JSON.stringify(meta), SESSION_TTL_SECONDS);

    return meta;
  }

  /**
   * Retrieve a session by ID.  Returns null when the session does not exist
   * or has expired.
   */
  async get(sessionId: string): Promise<SessionMeta | null> {
    const raw = await cacheGet(redisKey(sessionId));
    if (!raw) return null;
    return JSON.parse(raw) as SessionMeta;
  }

  /**
   * Persist an updated trace snapshot and refresh the TTL so active sessions
   * do not expire while the CLI is still streaming.
   */
  async updateSnapshot(
    sessionId: string,
    snapshot: TraceSnapshot,
  ): Promise<boolean> {
    const meta = await this.get(sessionId);
    if (!meta) return false;

    meta.traceSnapshot = snapshot;
    meta.updatedAt = new Date().toISOString();

    await cacheSet(redisKey(sessionId), JSON.stringify(meta), SESSION_TTL_SECONDS);
    return true;
  }

  /**
   * Extend the TTL without changing any data (heartbeat from the CLI).
   */
  async touch(sessionId: string): Promise<boolean> {
    // We can only extend the TTL if the entry exists.
    const exists = await cacheGet(redisKey(sessionId));
    if (!exists) return false;
    await setExpiry(redisKey(sessionId), SESSION_TTL_SECONDS);
    return true;
  }

  /**
   * Remove a session immediately (e.g. CLI closes the debug session).
   */
  async delete(sessionId: string): Promise<boolean> {
    const count = await cacheDel(redisKey(sessionId));
    return count > 0;
  }

  /**
   * Verify that a bearer token matches the stored token for the given session.
   * Constant-time comparison prevents timing attacks.
   */
  async verifyToken(sessionId: string, token: string): Promise<boolean> {
    const meta = await this.get(sessionId);
    if (!meta) return false;

    // timingSafeEqual requires same-length buffers.
    const { timingSafeEqual } = await import("crypto");
    const a = Buffer.from(meta.token);
    const b = Buffer.from(token);
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }
}
