export {
  fingerprint,
  tryAcquire,
  publishResult,
  waitForResult,
  isBlacklisted,
  recordFailure,
  resetFailures,
  BLACKLIST_FAILURE_THRESHOLD,
  BLACKLIST_COOLDOWN_MS,
} from "./dedup";
export type { DedupAcquireResult } from "./dedup";

export {
  DEFAULT_IDEMPOTENCY_TTL_SEC,
  DEFAULT_IN_FLIGHT_LOCK_TTL_MS,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  resolveIdempotencyTtlSec,
  resolveInFlightLockTtlMs,
  validateIdempotencyKey,
  scopeIdempotencyKey,
  idempotencyRecordKey,
  idempotencyLockKey,
  getIdempotencyRecord,
  beginIdempotency,
  completeIdempotency,
  abortIdempotency,
} from "./idempotency";
export type {
  IdempotencyStatus,
  IdempotencyRecord,
  IdempotencyKeyValidationResult,
  BeginIdempotencyParams,
  BeginIdempotencyOutcome,
  CompleteIdempotencyParams,
} from "./idempotency";
