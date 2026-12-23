"use client";

import { useEffect, useRef, useState } from "react";
import type {
  DependencyHealth,
  HealthGuidance,
  ServerHealthSnapshot,
  ServerHealthState,
  WasmRuntimeStatus,
} from "@/lib/health";

// ---------------------------------------------------------------------------
// Visual tokens per health state
// ---------------------------------------------------------------------------

const STATE_STYLES: Record<
  ServerHealthState,
  { dot: string; label: string; badge: string; banner: string }
> = {
  healthy: {
    dot: "bg-emerald-400 shadow-[0_0_6px_1px] shadow-emerald-400/50",
    label: "Healthy",
    badge: "text-emerald-300 border-emerald-500/30 bg-emerald-950/40",
    banner: "",
  },
  degraded: {
    dot: "bg-amber-400 shadow-[0_0_6px_1px] shadow-amber-400/60",
    label: "Degraded",
    badge: "text-amber-200 border-amber-500/40 bg-amber-950/50",
    banner: "border-amber-500/40 bg-amber-950/85 text-amber-100",
  },
  offline: {
    dot: "bg-rose-500 shadow-[0_0_6px_1px] shadow-rose-500/60",
    label: "Offline",
    badge: "text-rose-200 border-rose-500/40 bg-rose-950/50",
    banner: "border-rose-500/40 bg-rose-950/90 text-rose-100",
  },
};

function formatLastChecked(checkedAt: number): string {
  if (!checkedAt) return "Checking…";
  const diffSec = Math.max(0, Math.round((Date.now() - checkedAt) / 1000));
  if (diffSec < 5) return "Just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  return `${Math.round(diffSec / 60)}m ago`;
}

function DependencyRow({
  name,
  dep,
}: {
  name: string;
  dep?: DependencyHealth;
}) {
  const status = dep?.status ?? "unknown";
  return (
    <li className="flex items-start justify-between gap-2 text-xs">
      <span className="text-slate-300">{name}</span>
      <span className="text-right">
        <span
          className={`inline-flex items-center gap-1.5 font-medium ${
            status === "up"
              ? "text-emerald-300"
              : status === "down"
                ? "text-rose-300"
                : "text-slate-400"
          }`}
        >
          <span
            aria-hidden="true"
            className={`inline-block h-1.5 w-1.5 rounded-full ${
              status === "up"
                ? "bg-emerald-400"
                : status === "down"
                  ? "bg-rose-400"
                  : "bg-slate-500"
            }`}
          />
          {status === "up"
            ? dep?.latency_ms !== undefined
              ? `Up (${dep.latency_ms} ms)`
              : "Up"
            : status === "down"
              ? "Down"
              : "Unknown"}
        </span>
        {dep?.status === "down" && dep.error && (
          <span className="block text-[11px] text-rose-300/80 max-w-[11rem] truncate">
            {dep.error}
          </span>
        )}
      </span>
    </li>
  );
}

// ---------------------------------------------------------------------------
// Header status dot + expandable status/impact popover
// ---------------------------------------------------------------------------

export interface ServerStatusIndicatorProps {
  snapshot: ServerHealthSnapshot;
  wasm: WasmRuntimeStatus;
  guidance: HealthGuidance;
  isChecking: boolean;
  isIdle: boolean;
  pollIntervalMs: number;
  onRetry: () => void;
  /** Controlled open state (optional — allows banner link to open the details panel). */
  open?: boolean;
  onOpenChange?: (nextOpen: boolean) => void;
}

export function ServerStatusIndicator({
  snapshot,
  wasm,
  guidance,
  isChecking,
  isIdle,
  pollIntervalMs,
  onRetry,
  open: controlledOpen,
  onOpenChange,
}: ServerStatusIndicatorProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpenRef = useRef((next: boolean) => {
    if (onOpenChange) {
      onOpenChange(next);
    } else {
      setUncontrolledOpen(next);
    }
  });
  setOpenRef.current = (next: boolean) => {
    if (onOpenChange) {
      onOpenChange(next);
    } else {
      setUncontrolledOpen(next);
    }
  };
  const setOpen = (next: boolean) => setOpenRef.current(next);

  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpenRef.current(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenRef.current(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [open]);

  const style = STATE_STYLES[snapshot.state];

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls="server-status-details"
        aria-label={`Server status: ${style.label}`}
        data-testid="server-status-indicator"
        data-health-state={snapshot.state}
        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 ${style.badge}`}
      >
        <span
          aria-hidden="true"
          className={`inline-block h-2 w-2 rounded-full ${style.dot} ${
            isChecking ? "animate-pulse" : ""
          }`}
        />
        <span>{style.label}</span>
      </button>

      {open && (
        <section
          id="server-status-details"
          role="region"
          aria-label="Server status details"
          className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-700 bg-slate-900 p-4 text-slate-200 shadow-2xl z-50"
        >
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                {guidance.headline}
              </h3>
              <p className="text-[11px] text-slate-400">
                Checked: {formatLastChecked(snapshot.checkedAt)} · Poll:{" "}
                {Math.round(pollIntervalMs / 1000)}s
                {isIdle ? " (idle backoff)" : ""}
              </p>
            </div>
            <button
              type="button"
              onClick={onRetry}
              disabled={isChecking}
              className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              {isChecking ? "Checking…" : "Retry now"}
            </button>
          </div>

          <p className="mt-2.5 text-xs leading-relaxed text-slate-300">
            {guidance.impact}
          </p>

          {/* Dependency health breakdown */}
          <div className="mt-3 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Dependencies
            </p>
            <ul className="space-y-1.5">
              <DependencyRow
                name="Soroban RPC"
                dep={snapshot.dependencies.soroban_rpc}
              />
              <DependencyRow name="Redis" dep={snapshot.dependencies.redis} />
              <DependencyRow
                name="Replay Queue"
                dep={snapshot.dependencies.worker_queue}
              />
            </ul>
          </div>

          {/* WASM fallback coordination status */}
          <div className="mt-2.5 flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-2 text-xs">
            <span className="text-slate-400">Local WASM fallback</span>
            <span
              className={
                wasm.wasmAvailable
                  ? wasm.fallbackActive
                    ? "font-medium text-amber-300"
                    : "font-medium text-emerald-300"
                  : "font-medium text-rose-300"
              }
            >
              {wasm.wasmAvailable
                ? wasm.fallbackActive
                  ? "Active"
                  : "Standby"
                : "Unavailable"}
            </span>
          </div>

          {/* Actionable guidance */}
          {guidance.actions.length > 0 && (
            <div className="mt-3">
              <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Recommended actions
              </p>
              <ul className="list-disc space-y-1 pl-4 text-xs text-slate-300">
                {guidance.actions.map((action) => (
                  <li key={action}>{action}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Subtle degraded / offline banner shown below header nav
// ---------------------------------------------------------------------------

export interface ServerStatusBannerProps {
  snapshot: ServerHealthSnapshot;
  wasm: WasmRuntimeStatus;
  guidance: HealthGuidance;
  isChecking: boolean;
  onInspectStatus: () => void;
  onRetry: () => void;
}

export function ServerStatusBanner({
  snapshot,
  wasm,
  guidance,
  isChecking,
  onInspectStatus,
  onRetry,
}: ServerStatusBannerProps) {
  const [dismissedState, setDismissedState] =
    useState<ServerHealthState | null>(null);

  if (snapshot.state === "healthy" || dismissedState === snapshot.state) {
    return null;
  }

  const style = STATE_STYLES[snapshot.state];

  return (
    <div
      role={snapshot.state === "offline" ? "alert" : "status"}
      aria-live={snapshot.state === "offline" ? "assertive" : "polite"}
      data-testid="server-status-banner"
      data-health-state={snapshot.state}
      className={`border-t px-4 py-2 text-xs ${style.banner}`}
    >
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span
            aria-hidden="true"
            className={`inline-block h-2 w-2 shrink-0 rounded-full ${style.dot}`}
          />
          <p className="leading-snug">
            <strong className="font-semibold">{guidance.headline}.</strong>{" "}
            <span>{guidance.impact}</span>{" "}
            {wasm.fallbackActive && wasm.wasmAvailable && (
              <span className="inline-block rounded bg-slate-900/60 px-1.5 py-0.5 text-[11px] font-medium">
                WASM fallback ready
              </span>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <a
            href="#server-status-details"
            onClick={(e) => {
              e.preventDefault();
              onInspectStatus();
            }}
            className="underline underline-offset-2 font-medium hover:opacity-90"
          >
            View status &amp; guidance
          </a>
          <button
            type="button"
            onClick={onRetry}
            disabled={isChecking}
            className="rounded border border-current/30 px-2 py-0.5 font-medium hover:bg-white/10 disabled:opacity-50"
          >
            {isChecking ? "Retrying…" : "Retry"}
          </button>
          <button
            type="button"
            onClick={() => setDismissedState(snapshot.state)}
            aria-label="Dismiss status banner"
            className="rounded px-1.5 py-0.5 hover:bg-white/10"
          >
            ×
          </button>
        </div>
      </div>
    </div>
  );
}
