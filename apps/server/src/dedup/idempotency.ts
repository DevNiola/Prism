/**
 * Redis-backed idempotency key store for replay submissions.
 *
 * Scopes keys by `(network, txHash, idempotencyKey)` so clients can safely
 * retry submissions on network errors or double-clicks without enqueueing
 * duplicate replay jobs, while still allowing key reuse across distinct
 * networks or transaction hashes.
 *
 * Key layout:
 *   grat:idempotency:record:<scopedHash>  – JSON IdempotencyRecord (TTL = ttlSec)
 *   grat:idempotency:lock:<scopedHash>    – atomic SET NX PX in-flight lock
 */
import { createHash, randomUUID } from "node:crypto";
import { acquireLock, cacheDel, cacheGet, cacheSet } from "../redis";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const IDEMPOTENCY_RECORD_PREFIX = "grat:idempotency:record:";
const IDEMPOTENCY_LOCK_PREFIX = "grat:idempotency:lock:";

/** Default TTL (seconds) for completed idempotency records (24 hours). */
export const DEFAULT_IDEMPOTENCY_TTL_SEC = 86_400;

/** Default TTL (ms) for an in-flight submission lock before it is considered stale. */
export const DEFAULT_IN_FLIGHT_LOCK_TTL_MS = 30_000;

/** Maximum permitted length of an Idempotency-Key header value. */
export const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

/** Permitted character set for Idempotency-Key values (URL-safe printable ASCII). */
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_\-:.]+$/;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type IdempotencyStatus = "in_flight" | "completed";

export interface IdempotencyRecord<T = unknown> {
  key: string;
  scopedKey: string;
  network: string;
  txHash: string;
  status: IdempotencyStatus;
  jobId?: string;
  statusCode?: number;
  result?: T;
  createdAt: string;
  updatedAt: string;
}

export type IdempotencyKeyValidationResult =
  | { valid: true; key: string | null }
  | { valid: false; error: string };

export interface BeginIdempotencyParams {
  key: string;
  network: string;
  txHash: string;
  requestId?: string;
  inFlightLockTtlMs?: number;
}

export type BeginIdempotencyOutcome<T = unknown> =
  | {
      outcome: "acquired";
      scopedKey: string;
      requestId: string;
      record: IdempotencyRecord<T>;
    }
  | {
      outcome: "replayed";
      scopedKey: string;
      record: IdempotencyRecord<T>;
    }
  | {
      outcome: "in_flight";
      scopedKey: string;
      record: IdempotencyRecord<T> | null;
    };

export interface CompleteIdempotencyParams<T = unknown> {
  key: string;
  network: string;
  txHash: string;
  jobId: string;
  statusCode: number;
  result: T;
  createdAt?: string;
  ttlSec?: number;
}

// ---------------------------------------------------------------------------
// Configuration helpers
// ---------------------------------------------------------------------------

export function resolveIdempotencyTtlSec(override?: number): number {
  if (override !== undefined && Number.isInteger(override) && override >= 1) {
    return override;
  }
  const envVal = process.env.IDEMPOTENCY_TTL_SEC;
  if (envVal !== undefined && envVal.trim() !== "") {
    const parsed = Number(envVal);
    if (Number.isInteger(parsed) && parsed >= 1) {
      return parsed;
    }
  }
  return DEFAULT_IDEMPOTENCY_TTL_SEC;
}

export function resolveInFlightLockTtlMs(override?: number): number {
  if (override !== undefined && Number.isInteger(override) && override >= 100) {
    return override;
  }
  const envVal = process.env.IDEMPOTENCY_LOCK_TTL_MS;
  if (envVal !== undefined && envVal.trim() !== "") {
    const parsed = Number(envVal);
    if (Number.isInteger(parsed) && parsed >= 100) {
      return parsed;
    }
  }
  return DEFAULT_IN_FLIGHT_LOCK_TTL_MS;
}

// ---------------------------------------------------------------------------
// Header validation & key scoping
// ---------------------------------------------------------------------------

/**
 * Validates the raw `Idempotency-Key` HTTP header value.
 * Returns `{ valid: true, key: null }` when the header is omitted.
 */
export function validateIdempotencyKey(
  rawHeader: unknown,
): IdempotencyKeyValidationResult {
  if (rawHeader === undefined) {
    return { valid: true, key: null };
  }

  if (Array.isArray(rawHeader)) {
    return {
      valid: false,
      error: "Multiple Idempotency-Key headers are not allowed",
    };
  }

  if (typeof rawHeader !== "string") {
    return {
      valid: false,
      error: "Idempotency-Key header must be a string",
    };
  }

  const trimmed = rawHeader.trim();
  if (trimmed.length === 0) {
    return {
      valid: false,
      error: "Idempotency-Key header must not be empty",
    };
  }

  if (trimmed.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    return {
      valid: false,
      error: `Idempotency-Key header must not exceed ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`,
    };
  }

  if (!IDEMPOTENCY_KEY_PATTERN.test(trimmed)) {
    return {
      valid: false,
      error:
        "Idempotency-Key header may only contain alphanumeric characters, hyphens, underscores, colons, and periods",
    };
  }

  return { valid: true, key: trimmed };
}

/**
 * Derives a deterministic SHA-256 scoped key bound to `(network, txHash, key)`.
 * Normalizes `network` and `txHash` to lowercase so case differences resolve
 * to the same idempotency slot while different networks or tx hashes remain
 * isolated.
 */
export function scopeIdempotencyKey(
  idempotencyKey: string,
  network: string,
  txHash: string,
): string {
  const canonical = `${network.trim().toLowerCase()}:${txHash.trim().toLowerCase()}:${idempotencyKey.trim()}`;
  return createHash("sha256").update(canonical).digest("hex");
}

export function idempotencyRecordKey(scopedKey: string): string {
  return `${IDEMPOTENCY_RECORD_PREFIX}${scopedKey}`;
}

export function idempotencyLockKey(scopedKey: string): string {
  return `${IDEMPOTENCY_LOCK_PREFIX}${scopedKey}`;
}

// ---------------------------------------------------------------------------
// Redis persistence operations
// ---------------------------------------------------------------------------

/**
 * Retrieves an existing idempotency record from Redis, or `null` if absent
 * or expired.
 */
export async function getIdempotencyRecord<T = unknown>(
  scopedKey: string,
): Promise<IdempotencyRecord<T> | null> {
  const raw = await cacheGet(idempotencyRecordKey(scopedKey));
  if (raw === null) {
    return null;
  }

  try {
    return JSON.parse(raw) as IdempotencyRecord<T>;
  } catch {
    return null;
  }
}

/**
 * Attempts to start processing a submission for a scoped idempotency key.
 *
 * - Returns `replayed` if a completed result is already cached in Redis.
 * - Returns `in_flight` if another request with the same scoped key is
 *   currently executing (conflict handling for concurrent submissions).
 * - Returns `acquired` when this caller won the atomic lock and should
 *   enqueue the replay job and call `completeIdempotency` (or
 *   `abortIdempotency` on failure).
 */
export async function beginIdempotency<T = unknown>(
  params: BeginIdempotencyParams,
): Promise<BeginIdempotencyOutcome<T>> {
  const key = params.key.trim();
  const network = params.network.trim().toLowerCase();
  const txHash = params.txHash.trim().toLowerCase();
  const requestId = params.requestId || randomUUID();
  const lockTtlMs = resolveInFlightLockTtlMs(params.inFlightLockTtlMs);
  const scopedKey = scopeIdempotencyKey(key, network, txHash);

  const existing = await getIdempotencyRecord<T>(scopedKey);
  if (existing) {
    if (existing.status === "completed") {
      return { outcome: "replayed", scopedKey, record: existing };
    }
    return { outcome: "in_flight", scopedKey, record: existing };
  }

  const acquired = await acquireLock(
    idempotencyLockKey(scopedKey),
    requestId,
    lockTtlMs,
  );

  if (!acquired) {
    const latest = await getIdempotencyRecord<T>(scopedKey);
    if (latest && latest.status === "completed") {
      return { outcome: "replayed", scopedKey, record: latest };
    }
    return { outcome: "in_flight", scopedKey, record: latest };
  }

  const now = new Date().toISOString();
  const inFlightRecord: IdempotencyRecord<T> = {
    key,
    scopedKey,
    network,
    txHash,
    status: "in_flight",
    createdAt: now,
    updatedAt: now,
  };

  const inFlightTtlSec = Math.max(1, Math.ceil(lockTtlMs / 1000));
  await cacheSet(
    idempotencyRecordKey(scopedKey),
    JSON.stringify(inFlightRecord),
    inFlightTtlSec,
  );

  return {
    outcome: "acquired",
    scopedKey,
    requestId,
    record: inFlightRecord,
  };
}

/**
 * Persists the completed result for a scoped idempotency key with the
 * configured TTL and releases the transient in-flight lock.
 */
export async function completeIdempotency<T = unknown>(
  scopedKey: string,
  params: CompleteIdempotencyParams<T>,
): Promise<IdempotencyRecord<T>> {
  const now = new Date().toISOString();
  const ttlSec = resolveIdempotencyTtlSec(params.ttlSec);

  const record: IdempotencyRecord<T> = {
    key: params.key.trim(),
    scopedKey,
    network: params.network.trim().toLowerCase(),
    txHash: params.txHash.trim().toLowerCase(),
    status: "completed",
    jobId: params.jobId,
    statusCode: params.statusCode,
    result: params.result,
    createdAt: params.createdAt ?? now,
    updatedAt: now,
  };

  await cacheSet(
    idempotencyRecordKey(scopedKey),
    JSON.stringify(record),
    ttlSec,
  );
  await cacheDel(idempotencyLockKey(scopedKey));

  return record;
}

/**
 * Cleans up an in-flight idempotency entry and lock if job enqueueing fails,
 * allowing subsequent client retries with the same key to proceed cleanly.
 */
export async function abortIdempotency(scopedKey: string): Promise<void> {
  await cacheDel(
    idempotencyRecordKey(scopedKey),
    idempotencyLockKey(scopedKey),
  );
}
