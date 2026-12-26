"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  HEALTH_IDLE_THRESHOLD_MS,
  HEALTH_POLL_ACTIVE_MS,
  buildHealthGuidance,
  computeNextPollIntervalMs,
  fetchServerHealth,
  getWasmRuntimeStatus,
  loadCachedHealthSnapshot,
  saveCachedHealthSnapshot,
  type HealthGuidance,
  type ServerHealthSnapshot,
  type WasmRuntimeStatus,
} from "@/lib/health";

export interface UseServerHealthOptions {
  /** Disable automatic polling (useful in isolated tests). */
  enabled?: boolean;
  /** Override idle inactivity threshold (ms) for testing. */
  idleThresholdMs?: number;
  /** Custom health fetcher override for testing. */
  fetcher?: (signal?: AbortSignal) => Promise<ServerHealthSnapshot>;
}

export interface UseServerHealthResult {
  snapshot: ServerHealthSnapshot;
  wasm: WasmRuntimeStatus;
  guidance: HealthGuidance;
  isChecking: boolean;
  isIdle: boolean;
  pollIntervalMs: number;
  consecutiveFailures: number;
  checkNow: () => Promise<void>;
}

const INITIAL_SNAPSHOT: ServerHealthSnapshot = {
  state: "healthy",
  version: null,
  checkedAt: 0,
  latencyMs: null,
  dependencies: {},
  reason: null,
};

/**
 * Polls the Prism server `/health/ready` endpoint with adaptive intervals:
 * - Hydrates immediately from last-known cached state in `localStorage`.
 * - Backs off automatically when the user is idle or the tab is hidden.
 * - Uses capped exponential backoff on degraded/offline responses.
 * - Coordinates status messaging with the client-side WASM fallback state.
 */
export function useServerHealth(
  options: UseServerHealthOptions = {},
): UseServerHealthResult {
  const {
    enabled = true,
    idleThresholdMs = HEALTH_IDLE_THRESHOLD_MS,
    fetcher = fetchServerHealth,
  } = options;

  const [snapshot, setSnapshot] = useState<ServerHealthSnapshot>(() => {
    return loadCachedHealthSnapshot() ?? INITIAL_SNAPSHOT;
  });
  const [isChecking, setIsChecking] = useState(false);
  const [isIdle, setIsIdle] = useState(false);
  const [consecutiveFailures, setConsecutiveFailures] = useState(0);
  const [pollIntervalMs, setPollIntervalMs] = useState(HEALTH_POLL_ACTIVE_MS);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const isIdleRef = useRef(false);
  const isHiddenRef = useRef(false);
  const failuresRef = useRef(0);
  const mountedRef = useRef(true);

  const scheduleNext = useCallback(
    (nextState: ServerHealthSnapshot["state"], runPoll: () => void) => {
      if (!enabled || !mountedRef.current) return;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }

      const delay = computeNextPollIntervalMs({
        state: nextState,
        isIdle: isIdleRef.current,
        isHidden: isHiddenRef.current,
        consecutiveFailures: failuresRef.current,
      });

      setPollIntervalMs(delay);
      timerRef.current = setTimeout(runPoll, delay);
    },
    [enabled],
  );

  const runCheck = useCallback(async () => {
    if (!mountedRef.current) return;

    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;

    setIsChecking(true);
    try {
      const next = await fetcher(controller.signal);
      if (!mountedRef.current || controller.signal.aborted) return;

      if (next.state === "healthy") {
        failuresRef.current = 0;
      } else {
        failuresRef.current += 1;
      }

      setConsecutiveFailures(failuresRef.current);
      setSnapshot(next);
      saveCachedHealthSnapshot(next);
      scheduleNext(next.state, () => {
        void runCheck();
      });
    } finally {
      if (mountedRef.current) {
        setIsChecking(false);
      }
    }
  }, [fetcher, scheduleNext]);

  // Track user activity & tab visibility for idle backoff
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;

    const resetIdleTimer = () => {
      const wasIdle = isIdleRef.current;
      isIdleRef.current = false;
      if (wasIdle) {
        setIsIdle(false);
        // Resume normal polling frequency immediately when returning from idle
        void runCheck();
      }

      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
      }
      idleTimerRef.current = setTimeout(() => {
        isIdleRef.current = true;
        setIsIdle(true);
      }, idleThresholdMs);
    };

    const handleVisibilityChange = () => {
      const hidden =
        typeof document !== "undefined" &&
        document.visibilityState === "hidden";
      isHiddenRef.current = hidden;
      if (hidden) {
        isIdleRef.current = true;
        setIsIdle(true);
      } else {
        resetIdleTimer();
      }
    };

    resetIdleTimer();

    const activityEvents: Array<keyof WindowEventMap> = [
      "pointerdown",
      "keydown",
      "scroll",
      "focus",
    ];
    for (const evt of activityEvents) {
      window.addEventListener(evt, resetIdleTimer, { passive: true });
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      for (const evt of activityEvents) {
        window.removeEventListener(evt, resetIdleTimer);
      }
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [enabled, idleThresholdMs, runCheck]);

  // Initial health poll & cleanup
  useEffect(() => {
    mountedRef.current = true;
    if (enabled) {
      void runCheck();
    }
    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      if (abortRef.current) abortRef.current.abort();
    };
  }, [enabled, runCheck]);

  const wasm = getWasmRuntimeStatus(snapshot.state);
  const guidance = buildHealthGuidance(snapshot, wasm);

  return {
    snapshot,
    wasm,
    guidance,
    isChecking,
    isIdle,
    pollIntervalMs,
    consecutiveFailures,
    checkNow: runCheck,
  };
}
