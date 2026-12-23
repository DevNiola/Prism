/**
 * Server health polling, adaptive backoff, caching, and WASM fallback
 * coordination for the web app status/heartbeat indicator.
 *
 * Mirrors the payload returned by `apps/server/src/routes/health.ts`
 * (`GET /health/ready`).
 */
import { getWasmError, isWasmLoaded } from "@/lib/wasm";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ServerHealthState = "healthy" | "degraded" | "offline";

export interface DependencyHealth {
  status: "up" | "down";
  latency_ms?: number;
  depth?: number;
  error?: string;
}

export interface ServerHealthDependencies {
  redis?: DependencyHealth;
  soroban_rpc?: DependencyHealth;
  worker_queue?: DependencyHealth;
}

export interface RawHealthResponse {
  status?: string;
  version?: string;
  dependencies?: ServerHealthDependencies;
}

export interface ServerHealthSnapshot {
  state: ServerHealthState;
  version: string | null;
  checkedAt: number;
  latencyMs: number | null;
  dependencies: ServerHealthDependencies;
  /** Human-readable summary of the primary issue, if degraded or offline. */
  reason: string | null;
}

export interface WasmRuntimeStatus {
  /** True when the browser WASM runtime is loaded or available without error. */
  wasmAvailable: boolean;
  /** True when the WASM module has completed initialization in this session. */
  wasmLoaded: boolean;
  /** True when local WASM fallback mode is explicitly flagged or actively covering backend degradation. */
  fallbackActive: boolean;
  /** Latest WASM load error message, if initialization failed. */
  wasmError: string | null;
}

export interface HealthGuidance {
  headline: string;
  impact: string;
  actions: string[];
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const HEALTH_CACHE_KEY = "prism:server-health:v1";

/** Base polling interval (ms) when active and server is healthy. */
export const HEALTH_POLL_ACTIVE_MS = 15_000;

/** Initial polling interval (ms) when active and degraded/offline (faster recovery check). */
export const HEALTH_POLL_DEGRADED_MS = 10_000;

/** Polling interval (ms) when the user is idle or the browser tab is hidden. */
export const HEALTH_POLL_IDLE_MS = 60_000;

/** Maximum exponential backoff interval (ms). */
export const HEALTH_POLL_MAX_BACKOFF_MS = 120_000;

/** Duration (ms) of user inactivity before entering idle backoff mode. */
export const HEALTH_IDLE_THRESHOLD_MS = 60_000;

const API_BASE =
  process.env.NEXT_PUBLIC_API_URL ||
  (process.env.NODE_ENV === "development" ? "http://localhost:3001" : "");

// ---------------------------------------------------------------------------
// Adaptive polling interval calculation
// ---------------------------------------------------------------------------

export interface PollIntervalParams {
  state: ServerHealthState;
  isIdle: boolean;
  isHidden: boolean;
  consecutiveFailures: number;
}

/**
 * Computes the next polling delay in milliseconds:
 * - Backs off when idle or when the tab is hidden (`HEALTH_POLL_IDLE_MS` up to
 *   `HEALTH_POLL_MAX_BACKOFF_MS`).
 * - Polls at `HEALTH_POLL_ACTIVE_MS` when healthy and active.
 * - Uses capped exponential backoff when degraded or offline to avoid hammering
 *   an impaired backend while still detecting recovery promptly.
 */
export function computeNextPollIntervalMs({
  state,
  isIdle,
  isHidden,
  consecutiveFailures,
}: PollIntervalParams): number {
  const failures = Math.max(0, consecutiveFailures);

  if (isHidden || isIdle) {
    const multiplier = Math.pow(2, Math.min(failures, 2));
    return Math.min(
      HEALTH_POLL_IDLE_MS * multiplier,
      HEALTH_POLL_MAX_BACKOFF_MS,
    );
  }

  if (state === "healthy") {
    return HEALTH_POLL_ACTIVE_MS;
  }

  const exponent = Math.min(Math.max(0, failures - 1), 4);
  return Math.min(
    HEALTH_POLL_DEGRADED_MS * Math.pow(2, exponent),
    HEALTH_POLL_MAX_BACKOFF_MS,
  );
}

// ---------------------------------------------------------------------------
// WASM fallback coordination
// ---------------------------------------------------------------------------

/**
 * Reads the current WASM fallback / availability state so health banners and
 * status details stay coherent with client-side WASM decoding capability.
 */
export function getWasmRuntimeStatus(
  serverState: ServerHealthState,
): WasmRuntimeStatus {
  const wasmErrorObj = getWasmError();
  const forceWasmFallbackEnv =
    process.env.NEXT_PUBLIC_WASM_FALLBACK === "true";
  const forceWasmFallbackWindow =
    typeof window !== "undefined" &&
    Boolean(
      (window as unknown as { __PRISM_WASM_FALLBACK__?: boolean })
        .__PRISM_WASM_FALLBACK__,
    );

  const wasmLoaded = isWasmLoaded();
  const wasmError = wasmErrorObj ? wasmErrorObj.message : null;
  const wasmAvailable = wasmError === null;
  const fallbackActive =
    wasmAvailable &&
    (forceWasmFallbackEnv ||
      forceWasmFallbackWindow ||
      serverState !== "healthy");

  return {
    wasmAvailable,
    wasmLoaded,
    fallbackActive,
    wasmError,
  };
}

// ---------------------------------------------------------------------------
// Health response classification & guidance
// ---------------------------------------------------------------------------

/**
 * Classifies a response from `GET /health/ready` into `healthy`, `degraded`,
 * or `offline` with a descriptive reason when impaired.
 */
export function classifyHealthPayload(
  httpStatus: number,
  payload: RawHealthResponse | null,
  latencyMs: number | null,
  now: number = Date.now(),
): ServerHealthSnapshot {
  if (!payload || typeof payload !== "object") {
    return {
      state: "offline",
      version: null,
      checkedAt: now,
      latencyMs,
      dependencies: {},
      reason: `Health endpoint returned HTTP ${httpStatus} without a valid payload.`,
    };
  }

  const deps: ServerHealthDependencies = payload.dependencies ?? {};
  const downDeps: string[] = [];

  if (deps.soroban_rpc?.status === "down") downDeps.push("Soroban RPC");
  if (deps.redis?.status === "down") downDeps.push("Redis");
  if (deps.worker_queue?.status === "down") downDeps.push("Replay worker queue");

  const isDegraded =
    payload.status === "degraded" ||
    httpStatus === 503 ||
    downDeps.length > 0;

  if (isDegraded) {
    const rpcDown = deps.soroban_rpc?.status === "down";
    const reason = rpcDown
      ? deps.soroban_rpc?.error
        ? `Soroban RPC is unreachable (${deps.soroban_rpc.error}).`
        : "Soroban RPC is currently unreachable."
      : downDeps.length > 0
        ? `Degraded dependencies: ${downDeps.join(", ")}.`
        : "Server reported degraded status.";

    return {
      state: "degraded",
      version: typeof payload.version === "string" ? payload.version : null,
      checkedAt: now,
      latencyMs,
      dependencies: deps,
      reason,
    };
  }

  if (httpStatus >= 200 && httpStatus < 300 && payload.status === "ok") {
    return {
      state: "healthy",
      version: typeof payload.version === "string" ? payload.version : null,
      checkedAt: now,
      latencyMs,
      dependencies: deps,
      reason: null,
    };
  }

  return {
    state: "offline",
    version: typeof payload.version === "string" ? payload.version : null,
    checkedAt: now,
    latencyMs,
    dependencies: deps,
    reason: `Unexpected health status (HTTP ${httpStatus}).`,
  };
}

/**
 * Fetches live health from `/health/ready` (falling back to `/health` if
 * needed) and returns a normalized `ServerHealthSnapshot`. Never throws.
 */
export async function fetchServerHealth(
  signal?: AbortSignal,
): Promise<ServerHealthSnapshot> {
  const startedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  const url = `${API_BASE}/health/ready`;

  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal,
    });
    const endedAt =
      typeof performance !== "undefined" ? performance.now() : Date.now();
    const latencyMs = Math.max(0, Math.round(endedAt - startedAt));

    let payload: RawHealthResponse | null = null;
    try {
      payload = (await res.json()) as RawHealthResponse;
    } catch {
      payload = null;
    }

    return classifyHealthPayload(res.status, payload, latencyMs);
  } catch (err) {
    const message =
      err instanceof Error && err.message
        ? err.message
        : "Unable to reach the Prism backend server.";

    return {
      state: "offline",
      version: null,
      checkedAt: Date.now(),
      latencyMs: null,
      dependencies: {},
      reason: message,
    };
  }
}

/**
 * Produces coherent, actionable status guidance coordinating backend health
 * with the client-side WASM fallback runtime.
 */
export function buildHealthGuidance(
  snapshot: ServerHealthSnapshot,
  wasm: WasmRuntimeStatus,
): HealthGuidance {
  if (snapshot.state === "healthy") {
    return {
      headline: "All systems operational",
      impact: wasm.fallbackActive
        ? "Backend services are healthy. Local WASM fallback mode is also enabled for in-browser decoding."
        : "Backend API, Soroban RPC, Redis, and replay workers are responding normally.",
      actions: [
        "Transaction decoding, live replay streaming, and AI explanations are fully available.",
      ],
    };
  }

  if (snapshot.state === "degraded") {
    const rpcDown = snapshot.dependencies.soroban_rpc?.status === "down";
    const redisDown = snapshot.dependencies.redis?.status === "down";
    const queueDown = snapshot.dependencies.worker_queue?.status === "down";

    const headline = rpcDown
      ? "Degraded: Soroban RPC unreachable"
      : "Degraded: Backend dependency issue";

    const impactParts: string[] = [];
    if (rpcDown) {
      impactParts.push(
        "Fetching transactions by hash and live network replay may fail while Soroban RPC is down.",
      );
    }
    if (redisDown || queueDown) {
      impactParts.push(
        "Queued replay jobs, session persistence, or response caching may be delayed.",
      );
    }
    if (impactParts.length === 0) {
      impactParts.push(
        snapshot.reason || "One or more backend dependencies are impaired.",
      );
    }

    if (wasm.wasmAvailable) {
      impactParts.push(
        "Local WASM fallback remains active — you can still decode raw XDR payloads directly in your browser.",
      );
    } else {
      impactParts.push(
        "Local WASM fallback is also unavailable; reload the page to retry WASM initialization.",
      );
    }

    const actions: string[] = [];
    if (rpcDown) {
      actions.push(
        "Switch networks or configure a custom RPC endpoint using the Network selector.",
      );
    }
    if (wasm.wasmAvailable) {
      actions.push(
        "Use raw XDR input on the Decode page to inspect errors locally via WASM.",
      );
    } else {
      actions.push("Reload the page to re-initialize the browser WASM runtime.");
    }
    actions.push("Click Retry now to re-check server health.");

    return {
      headline,
      impact: impactParts.join(" "),
      actions,
    };
  }

  // Offline
  return {
    headline: "Backend server offline",
    impact: wasm.wasmAvailable
      ? "Unable to reach the Prism API server. Live replays, session sharing, and AI explanations are unavailable, but local WASM fallback decoding still works in your browser."
      : "Unable to reach the Prism API server and local WASM fallback failed to initialize.",
    actions: [
      "Check your internet connection or verify the configured API URL (NEXT_PUBLIC_API_URL).",
      wasm.wasmAvailable
        ? "Continue decoding raw XDR locally on the Decode page using the WASM fallback."
        : "Refresh the page to attempt WASM recovery once connectivity returns.",
      "Click Retry now once the server is back online.",
    ],
  };
}

// ---------------------------------------------------------------------------
// localStorage cache for last-known state
// ---------------------------------------------------------------------------

function isValidDependency(value: unknown): value is DependencyHealth {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return candidate.status === "up" || candidate.status === "down";
}

export function loadCachedHealthSnapshot(): ServerHealthSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(HEALTH_CACHE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const obj = parsed as Record<string, unknown>;

    if (
      obj.state !== "healthy" &&
      obj.state !== "degraded" &&
      obj.state !== "offline"
    ) {
      return null;
    }
    if (typeof obj.checkedAt !== "number" || !Number.isFinite(obj.checkedAt)) {
      return null;
    }

    const rawDeps =
      typeof obj.dependencies === "object" && obj.dependencies !== null
        ? (obj.dependencies as Record<string, unknown>)
        : {};
    const dependencies: ServerHealthDependencies = {};
    if (isValidDependency(rawDeps.redis)) dependencies.redis = rawDeps.redis;
    if (isValidDependency(rawDeps.soroban_rpc))
      dependencies.soroban_rpc = rawDeps.soroban_rpc;
    if (isValidDependency(rawDeps.worker_queue))
      dependencies.worker_queue = rawDeps.worker_queue;

    return {
      state: obj.state,
      version: typeof obj.version === "string" ? obj.version : null,
      checkedAt: obj.checkedAt,
      latencyMs: typeof obj.latencyMs === "number" ? obj.latencyMs : null,
      dependencies,
      reason: typeof obj.reason === "string" ? obj.reason : null,
    };
  } catch {
    return null;
  }
}

export function saveCachedHealthSnapshot(
  snapshot: ServerHealthSnapshot,
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(HEALTH_CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}
