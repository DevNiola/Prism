import { EventEmitter } from "node:events";
import { config } from "../config";
import { logger } from "../logger";
import { incrBy, decrBy, getNumber, setExpiry } from "../redis";
import {
  BudgetExceededError,
  BudgetWarningError,
  ConcurrencyLimitError,
} from "./errors";
import type { BudgetStatus, SessionBudgetStatus, BudgetAlertEvent } from "../ai/types";

// ---------------------------------------------------------------------------
// Redis key constants
// ---------------------------------------------------------------------------
const HOURLY_KEY = "grat:budget:hourly";
const DAILY_KEY = "grat:budget:daily";
const CONCURRENT_KEY = "grat:budget:concurrent";

export const budgetWarningEmitter = new EventEmitter();

interface ResourceUsage {
  cpu_used: number;
  memory_used: number;
  cpu_limit: number;
  memory_limit: number;
}

// ---------------------------------------------------------------------------
// Time helpers
// ---------------------------------------------------------------------------

/** Seconds remaining until the top of the next hour. */
function secondsUntilNextHour(): number {
  const now = new Date();
  const next = new Date(now);
  next.setMinutes(0, 0, 0);
  next.setHours(next.getHours() + 1);
  return Math.ceil((next.getTime() - now.getTime()) / 1000);
}

/** Seconds remaining until midnight UTC. */
function secondsUntilMidnightUTC(): number {
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  tomorrow.setUTCHours(0, 0, 0, 0);
  return Math.ceil((tomorrow.getTime() - now.getTime()) / 1000);
}

function hourlyResetDate(): Date {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return d;
}

function dailyResetDate(): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

// ---------------------------------------------------------------------------
// Budget enforcement
// ---------------------------------------------------------------------------

/**
 * Pre-flight check: is a new AI request allowed given current usage?
 * Throws `BudgetExceededError` or `ConcurrencyLimitError` when limits are hit.
 */
export async function assertBudgetAvailable(): Promise<void> {
  const status = await getBudgetStatus();

  if (!status.allowed) {
    if (status.concurrent_active >= status.concurrent_limit) {
      throw new ConcurrencyLimitError(
        status.concurrent_active,
        status.concurrent_limit,
      );
    }
    throw new BudgetExceededError({
      hourlyRemaining: status.hourly_remaining,
      dailyRemaining: status.daily_remaining,
      resetAt:
        status.hourly_remaining <= 0
          ? new Date(status.hourly_reset_at)
          : new Date(status.daily_reset_at),
    });
  }
}

/**
 * Return current budget status without throwing.
 */
export async function getBudgetStatus(): Promise<BudgetStatus> {
  const [hourlyUsed, dailyUsed, concurrent] = await Promise.all([
    getNumber(HOURLY_KEY),
    getNumber(DAILY_KEY),
    getNumber(CONCURRENT_KEY),
  ]);

  const { hourlyTokenLimit, dailyTokenLimit, maxConcurrentRequests } =
    config.budget;

  const hourlyRemaining = Math.max(0, hourlyTokenLimit - hourlyUsed);
  const dailyRemaining = Math.max(0, dailyTokenLimit - dailyUsed);

  const allowed =
    hourlyRemaining > 0 &&
    dailyRemaining > 0 &&
    concurrent < maxConcurrentRequests;

  return {
    allowed,
    hourly_remaining: hourlyRemaining,
    daily_remaining: dailyRemaining,
    concurrent_active: concurrent,
    concurrent_limit: maxConcurrentRequests,
    hourly_reset_at: hourlyResetDate().toISOString(),
    daily_reset_at: dailyResetDate().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Recording usage
// ---------------------------------------------------------------------------

/**
 * Record `tokensUsed` against the hourly and daily counters.
 * Automatically sets expiry on first write so counters reset naturally.
 */
export async function recordUsage(tokensUsed: number): Promise<void> {
  const [hourlyNew, dailyNew] = await Promise.all([
    incrBy(HOURLY_KEY, tokensUsed),
    incrBy(DAILY_KEY, tokensUsed),
  ]);

  // Set expiry on first increment (counter was 0 before this write).
  if (hourlyNew === tokensUsed) {
    await setExpiry(HOURLY_KEY, secondsUntilNextHour());
  }
  if (dailyNew === tokensUsed) {
    await setExpiry(DAILY_KEY, secondsUntilMidnightUTC());
  }
}

// ---------------------------------------------------------------------------
// Concurrency semaphore
// ---------------------------------------------------------------------------

/**
 * Increment the concurrent-request counter. Call `releaseConcurrency()`
 * when the request finishes.
 */
export async function acquireConcurrency(): Promise<number> {
  return incrBy(CONCURRENT_KEY, 1);
}

/**
 * Decrement the concurrent-request counter.
 * Floors at 0 to avoid drift from crash scenarios.
 */
export async function releaseConcurrency(): Promise<number> {
  const val = await decrBy(CONCURRENT_KEY, 1);
  return Math.max(0, val);
}

export async function checkReplayBudget(
  txHash: string,
  usage: ResourceUsage,
  previousUsage?: ResourceUsage | null,
): Promise<void> {
  const checks = [
    {
      resource: "cpu" as const,
      used: usage.cpu_used,
      limit: usage.cpu_limit,
      previousUsed: previousUsage?.cpu_used,
      previousLimit: previousUsage?.cpu_limit,
      threshold: config.budget.cpuWarningThresholdPercent,
    },
    {
      resource: "memory" as const,
      used: usage.memory_used,
      limit: usage.memory_limit,
      previousUsed: previousUsage?.memory_used,
      previousLimit: previousUsage?.memory_limit,
      threshold: config.budget.memoryWarningThresholdPercent,
    },
  ];

  for (const check of checks) {
    if (check.limit <= 0 || (check.used / check.limit) * 100 < check.threshold) {
      continue;
    }

    if (
      previousUsage &&
      check.previousLimit &&
      check.previousUsed !== undefined &&
      (check.previousUsed / check.previousLimit) * 100 >= check.threshold
    ) {
      continue;
    }

    const warning = new BudgetWarningError({
      txHash,
      resource: check.resource,
      used: check.used,
      limit: check.limit,
      thresholdPercent: check.threshold,
    });
    budgetWarningEmitter.emit("warning", warning);

    if (config.budget.alertWebhookUrl) {
      try {
        const response = await fetch(config.budget.alertWebhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tx_hash: warning.tx_hash,
            resource: warning.resource,
            usage: {
              used: warning.used,
              limit: warning.limit,
              percent: warning.usage_percent,
            },
            threshold_percent: warning.threshold_percent,
          }),
          signal: AbortSignal.timeout(5_000),
        });
        if (!response.ok) {
          logger.warn(`Budget alert webhook returned HTTP ${response.status}`, {
            status: response.status,
          });
        }
      } catch (error) {
        logger.warn("Budget alert webhook delivery failed", {
          error: String(error),
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Session-scoped BudgetTracker
// ---------------------------------------------------------------------------

/** Default fractional thresholds (50 %, 75 %, 90 %). */
const DEFAULT_THRESHOLDS: readonly number[] = [0.5, 0.75, 0.9];

interface SessionState {
  consumed: number;
  limit: number;
  /** Set of thresholds (as the original fraction) that have already fired. */
  firedThresholds: Set<number>;
}

/**
 * Tracks cost consumption for individual sessions and emits `budget_alert`
 * events when consumption crosses configured thresholds.
 *
 * Usage:
 * ```ts
 * const tracker = new BudgetTracker({ limit: 1000, thresholds: [0.5, 0.75, 0.9] });
 * tracker.on("budget_alert", (evt: BudgetAlertEvent) => { ... });
 * tracker.record("session-1", 300);
 * ```
 */
export class BudgetTracker extends EventEmitter {
  private readonly thresholds: readonly number[];
  private readonly defaultLimit: number;
  private readonly sessions = new Map<string, SessionState>();

  /**
   * @param opts.thresholds  Fractional thresholds to watch, e.g. [0.5, 0.75, 0.9].
   *                         Defaults to [0.5, 0.75, 0.9].
   * @param opts.limit       Default per-session cost limit. Required when
   *                         `record()` is called without an explicit limit.
   */
  constructor(opts: { thresholds?: number[]; limit: number }) {
    super();
    this.thresholds = [...(opts.thresholds ?? DEFAULT_THRESHOLDS)].sort(
      (a, b) => a - b,
    );
    this.defaultLimit = opts.limit;
  }

  /**
   * Add `cost` to the running total for `sessionId` and fire any thresholds
   * that are newly crossed.
   *
   * @param sessionId  Arbitrary session identifier (tx hash, user id, …).
   * @param cost       Non-negative cost units to add.
   * @param limit      Per-session limit. Falls back to the constructor default.
   */
  record(sessionId: string, cost: number, limit?: number): void {
    if (cost < 0) {
      throw new RangeError(`cost must be non-negative, got ${cost}`);
    }

    const resolvedLimit = limit ?? this.defaultLimit;

    if (!this.sessions.has(sessionId)) {
      this.sessions.set(sessionId, {
        consumed: 0,
        limit: resolvedLimit,
        firedThresholds: new Set(),
      });
    }

    const state = this.sessions.get(sessionId)!;
    state.consumed += cost;

    for (const threshold of this.thresholds) {
      if (state.firedThresholds.has(threshold)) {
        continue; // already fired — deduplicate
      }

      if (state.consumed / state.limit >= threshold) {
        state.firedThresholds.add(threshold);

        const percentage = parseFloat(
          ((state.consumed / state.limit) * 100).toFixed(2),
        );

        const event: BudgetAlertEvent = {
          sessionId,
          threshold,
          consumed: state.consumed,
          limit: state.limit,
          percentage,
        };

        logger.warn("Budget threshold crossed", {
          sessionId,
          threshold,
          percentage,
          consumed: state.consumed,
          limit: state.limit,
        });

        // Emit locally (for ws/trace-stream and in-process listeners)
        budgetWarningEmitter.emit("budget_alert", event);
        // Also emit on this instance so callers can scope their listener
        this.emit("budget_alert", event);
      }
    }
  }

  /**
   * Return the current consumption status for `sessionId`.
   * Returns zeroed values for sessions that have not yet been recorded.
   */
  getSessionStatus(sessionId: string): SessionBudgetStatus {
    const state = this.sessions.get(sessionId);

    if (!state) {
      return {
        consumed: 0,
        limit: this.defaultLimit,
        percentage: 0,
        activeAlerts: [],
      };
    }

    const percentage = parseFloat(
      ((state.consumed / state.limit) * 100).toFixed(2),
    );

    const activeAlerts = [...state.firedThresholds].map(
      (t) => `${Math.round(t * 100)}%`,
    );

    return { consumed: state.consumed, limit: state.limit, percentage, activeAlerts };
  }

  /** Remove all state for `sessionId` (call after a session ends). */
  clearSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /** Remove all tracked sessions. */
  clearAll(): void {
    this.sessions.clear();
  }
}
