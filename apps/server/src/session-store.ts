import Redis from "ioredis";
import { randomBytes } from "crypto";
import type { SessionHistoryQuery, CursorPayload } from "./validators/schemas";
import {
  decodeCursor,
  encodeCursor,
  SESSION_PAGE_SIZE_DEFAULT,
  SESSION_PAGE_SIZE_MAX,
} from "./validators/schemas";

/** How long (seconds) a session stays alive in Redis without a heartbeat. */
const SESSION_TTL_SECONDS = 3600; // 1 hour

/** Sorted-set key that tracks all sessions ordered by creation time. */
const SESSION_INDEX_KEY = "grat:session-index";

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

export interface SessionHistoryPage {
  sessions: Omit<SessionMeta, "token">[];
  nextCursor: string | null;
  total: number;
}

function redisKey(sessionId: string): string {
  return `grat:session:${sessionId}`;
}

export class SessionStore {
  private redis: Redis;

  constructor(redisUrl: string) {
    this.redis = new Redis(redisUrl, {
      // Fail fast on startup rather than silently queuing commands forever.
      enableOfflineQueue: false,
      lazyConnect: true,
    });
  }

  async connect(): Promise<void> {
    await this.redis.connect();
  }

  async disconnect(): Promise<void> {
    await this.redis.quit();
  }

  /**
   * Create a brand-new session and persist it in Redis.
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

    const pipeline = this.redis.pipeline();
    pipeline.set(redisKey(sessionId), JSON.stringify(meta), "EX", SESSION_TTL_SECONDS);
    // Index entry: score = unix-ms timestamp for stable ordering by creation time.
    pipeline.zadd(SESSION_INDEX_KEY, Date.parse(now), sessionId);
    await pipeline.exec();

    return meta;
  }

  /**
   * Return a paginated, filtered list of sessions ordered by (createdAt DESC, sessionId ASC).
   * The cursor is an opaque base64url token encoding { createdAt, sessionId }.
   */
  async list(query: SessionHistoryQuery = {}): Promise<SessionHistoryPage> {
    const limit = Math.min(
      Math.max(1, query.limit ?? SESSION_PAGE_SIZE_DEFAULT),
      SESSION_PAGE_SIZE_MAX,
    );

    // Determine the cursor position in the sorted set.
    let cursorScore = Number.POSITIVE_INFINITY;
    let cursorId: string | null = null;

    if (query.cursor) {
      const payload: CursorPayload | null = decodeCursor(query.cursor);
      if (!payload) {
        throw Object.assign(new Error("Invalid cursor"), { statusCode: 400 });
      }
      cursorScore = Date.parse(payload.createdAt);
      cursorId = payload.sessionId;
    }

    // Pull all candidate IDs from the sorted set in reverse order (newest first).
    // We use ZREVRANGEBYSCORE with the cursor score as the upper bound.
    // Because multiple sessions can share the same millisecond we over-fetch and
    // apply tie-breaking in memory, which keeps the approach stable under
    // concurrent inserts without locking.
    const OVER_FETCH = limit * 5 + 20;
    const rawIds: string[] = await this.redis.zrevrangebyscore(
      SESSION_INDEX_KEY,
      cursorScore,
      "-inf",
      "LIMIT",
      0,
      OVER_FETCH,
    );

    // Fetch session data for all candidates in a single pipeline call.
    if (rawIds.length === 0) {
      return { sessions: [], nextCursor: null, total: await this.redis.zcard(SESSION_INDEX_KEY) };
    }

    const pipeline = this.redis.pipeline();
    for (const id of rawIds) {
      pipeline.get(redisKey(id));
    }
    const results = await pipeline.exec();

    const candidates: SessionMeta[] = [];
    for (let i = 0; i < rawIds.length; i++) {
      const raw = results?.[i]?.[1] as string | null;
      if (!raw) continue; // expired
      try {
        candidates.push(JSON.parse(raw) as SessionMeta);
      } catch {
        // skip corrupted entries
      }
    }

    // Apply cursor tie-break: skip entries that fall at the same millisecond
    // but were already delivered in the previous page.
    let startIdx = 0;
    if (cursorId) {
      // Find the cursor entry and skip everything up to and including it.
      const idx = candidates.findIndex(
        (s) => s.sessionId === cursorId && Date.parse(s.createdAt) === cursorScore,
      );
      if (idx !== -1) startIdx = idx + 1;
    }
    const afterCursor = candidates.slice(startIdx);

    // Apply filters.
    const filtered = afterCursor.filter((s) => {
      if (query.network && s.network !== query.network) return false;
      if (query.from && new Date(s.createdAt) < new Date(query.from)) return false;
      if (query.to && new Date(s.createdAt) > new Date(query.to)) return false;
      if (query.errorCode) {
        const errField = s.traceSnapshot?.error ?? "";
        if (!errField.toLowerCase().includes(query.errorCode.toLowerCase())) return false;
      }
      if (query.errorSeverity && query.errorSeverity !== "none") {
        // Map severity to a check: a session qualifies when its snapshot has an
        // error (any non-empty error string satisfies "error"/"warning"/"fatal").
        const hasError = !!(s.traceSnapshot?.error);
        if (!hasError) return false;
      }
      return true;
    });

    const page = filtered.slice(0, limit);
    const hasMore = filtered.length > limit;

    let nextCursor: string | null = null;
    if (hasMore && page.length > 0) {
      const last = page[page.length - 1];
      nextCursor = encodeCursor({ createdAt: last.createdAt, sessionId: last.sessionId });
    }

    // Strip tokens before returning.
    const sanitised = page.map(({ token: _t, ...rest }) => rest);

    return {
      sessions: sanitised,
      nextCursor,
      total: await this.redis.zcard(SESSION_INDEX_KEY),
    };
  }

  /**
   * Retrieve a session by ID.  Returns null when the session does not exist or
   * has expired.
   */
  async get(sessionId: string): Promise<SessionMeta | null> {
    const raw = await this.redis.get(redisKey(sessionId));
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

    await this.redis.set(
      redisKey(sessionId),
      JSON.stringify(meta),
      "EX",
      SESSION_TTL_SECONDS,
    );
    return true;
  }

  /**
   * Extend the TTL without changing any data (heartbeat from the CLI).
   */
  async touch(sessionId: string): Promise<boolean> {
    const result = await this.redis.expire(
      redisKey(sessionId),
      SESSION_TTL_SECONDS,
    );
    return result === 1;
  }

  /**
   * Remove a session immediately (e.g. CLI closes the debug session).
   * Also removes the entry from the sorted-set index.
   */
  async delete(sessionId: string): Promise<boolean> {
    const pipeline = this.redis.pipeline();
    pipeline.del(redisKey(sessionId));
    pipeline.zrem(SESSION_INDEX_KEY, sessionId);
    const results = await pipeline.exec();
    return (results?.[0]?.[1] as number) === 1;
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
