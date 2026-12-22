import { logger } from "../logger";
import {
  rpcBreakerState,
  rpcBreakerStateTransitionsTotal,
} from "../metrics";

export type CircuitState = "closed" | "open" | "half-open";

export interface CircuitBreakerOptions {
  /** Consecutive failures required before the circuit opens. */
  failureThreshold: number;
  /** How long the circuit stays open before a half-open probe is allowed. */
  resetTimeoutMs: number;
  /** Identifier used in logs and metrics (e.g. "soroban-rpc"). */
  name: string;
}

export interface CircuitBreakerSnapshot {
  name: string;
  state: CircuitState;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  lastFailureAt: number | null;
  lastStateChangeAt: number | null;
  openedAt: number | null;
  totalTransitions: number;
}

/** Thrown when a call is attempted while the circuit is open. */
export class CircuitOpenError extends Error {
  public readonly breakerName: string;

  constructor(name: string) {
    super(
      `Circuit breaker '${name}' is open; upstream calls are suspended until the reset timeout elapses.`,
    );
    this.name = "CircuitOpenError";
    this.breakerName = name;
  }
}

const STATE_WEIGHT: Record<CircuitState, number> = {
  closed: 0,
  "half-open": 1,
  open: 2,
};

/**
 * Minimal closed/open/half-open circuit breaker.
 *
 * - closed: calls pass through; failures increment the counter, successes reset it.
 * - open: calls are rejected immediately; after `resetTimeoutMs` the breaker
 *   reports half-open and lets one probe through.
 * - half-open: a successful probe closes the breaker; a failed probe re-opens it
 *   for another reset window.
 *
 * State transitions are logged and exported as Prometheus metrics.
 */
export class CircuitBreaker {
  private state: CircuitState = "closed";
  private consecutiveFailures = 0;
  private consecutiveSuccesses = 0;
  private lastFailureAt: number | null = null;
  private lastStateChangeAt: number | null = null;
  private openedAt: number | null = null;
  private totalTransitions = 0;
  private halfOpenProbeInFlight = false;

  constructor(private readonly options: CircuitBreakerOptions) {}

  get name(): string {
    return this.options.name;
  }

  /** Current state, lazily transitioning open → half-open after the reset window. */
  currentState(): CircuitState {
    if (
      this.state === "open" &&
      this.lastFailureAt !== null &&
      Date.now() - this.lastFailureAt >= this.options.resetTimeoutMs
    ) {
      this.transition("half-open");
    }
    return this.state;
  }

  /** True when the caller is allowed to attempt an upstream call right now. */
  allowsCall(): boolean {
    const state = this.currentState();
    if (state === "open") return false;
    if (state === "half-open") {
      if (this.halfOpenProbeInFlight) return false;
      this.halfOpenProbeInFlight = true;
    }
    return true;
  }

  recordSuccess(): void {
    this.halfOpenProbeInFlight = false;
    this.consecutiveFailures = 0;
    this.consecutiveSuccesses += 1;
    if (this.state === "half-open") {
      this.transition("closed");
    }
    this.publishGauge();
  }

  recordFailure(): void {
    this.halfOpenProbeInFlight = false;
    this.consecutiveSuccesses = 0;
    this.consecutiveFailures += 1;
    this.lastFailureAt = Date.now();

    if (this.state === "half-open") {
      this.transition("open");
    } else if (
      this.state === "closed" &&
      this.consecutiveFailures >= this.options.failureThreshold
    ) {
      this.transition("open");
    }
    this.publishGauge();
  }

  snapshot(): CircuitBreakerSnapshot {
    return {
      name: this.options.name,
      state: this.currentState(),
      consecutiveFailures: this.consecutiveFailures,
      consecutiveSuccesses: this.consecutiveSuccesses,
      lastFailureAt: this.lastFailureAt,
      lastStateChangeAt: this.lastStateChangeAt,
      openedAt: this.openedAt,
      totalTransitions: this.totalTransitions,
    };
  }

  private transition(next: CircuitState): void {
    if (this.state === next) return;

    const previous = this.state;
    this.state = next;
    this.lastStateChangeAt = Date.now();
    this.totalTransitions += 1;

    if (next === "open") {
      this.openedAt = Date.now();
    } else if (next === "closed") {
      this.openedAt = null;
    }

    logger.warn("RPC circuit breaker state changed", {
      breaker: this.options.name,
      from: previous,
      to: next,
      consecutive_failures: this.consecutiveFailures,
    });

    try {
      rpcBreakerState.set(STATE_WEIGHT[next]);
      rpcBreakerStateTransitionsTotal.inc({ from: previous, to: next });
    } catch {
      // Metrics registry problems must never break request handling.
    }
  }

  private publishGauge(): void {
    try {
      rpcBreakerState.set(STATE_WEIGHT[this.currentState()]);
    } catch {
      // Ignore gauge publication failures.
    }
  }
}
