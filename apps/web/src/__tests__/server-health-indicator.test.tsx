import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import {
  HEALTH_CACHE_KEY,
  HEALTH_POLL_ACTIVE_MS,
  HEALTH_POLL_DEGRADED_MS,
  HEALTH_POLL_IDLE_MS,
  HEALTH_POLL_MAX_BACKOFF_MS,
  buildHealthGuidance,
  classifyHealthPayload,
  computeNextPollIntervalMs,
  loadCachedHealthSnapshot,
  saveCachedHealthSnapshot,
  type ServerHealthSnapshot,
} from "@/lib/health";
import {
  ServerStatusBanner,
  ServerStatusIndicator,
} from "@/components/layout/ServerStatusIndicator";
import { useServerHealth } from "@/hooks/useServerHealth";

// ---------------------------------------------------------------------------
// Pure health classification & adaptive polling backoff tests
// ---------------------------------------------------------------------------

describe("Server health classification & adaptive polling", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("classifies a 200 ok response with all dependencies up as healthy", () => {
    const snap = classifyHealthPayload(
      200,
      {
        status: "ok",
        version: "0.1.0",
        dependencies: {
          redis: { status: "up", latency_ms: 3 },
          soroban_rpc: { status: "up", latency_ms: 42 },
          worker_queue: { status: "up", latency_ms: 2, depth: 0 },
        },
      },
      50,
    );

    expect(snap.state).toBe("healthy");
    expect(snap.reason).toBeNull();
    expect(snap.dependencies.soroban_rpc?.status).toBe("up");
  });

  it("classifies a 503 response with Soroban RPC down as degraded with RPC reason", () => {
    const snap = classifyHealthPayload(
      503,
      {
        status: "degraded",
        version: "0.1.0",
        dependencies: {
          redis: { status: "up", latency_ms: 4 },
          soroban_rpc: {
            status: "down",
            latency_ms: 5000,
            error: "RPC returned HTTP 503",
          },
          worker_queue: { status: "up", latency_ms: 2, depth: 1 },
        },
      },
      5010,
    );

    expect(snap.state).toBe("degraded");
    expect(snap.reason).toContain("Soroban RPC");
    expect(snap.reason).toContain("503");
  });

  it("classifies invalid/null responses as offline", () => {
    const snap = classifyHealthPayload(502, null, 20);
    expect(snap.state).toBe("offline");
    expect(snap.reason).toContain("502");
  });

  it("backs off polling interval when idle or hidden", () => {
    const activeHealthy = computeNextPollIntervalMs({
      state: "healthy",
      isIdle: false,
      isHidden: false,
      consecutiveFailures: 0,
    });
    const idleHealthy = computeNextPollIntervalMs({
      state: "healthy",
      isIdle: true,
      isHidden: false,
      consecutiveFailures: 0,
    });
    const hiddenWithFailures = computeNextPollIntervalMs({
      state: "offline",
      isIdle: false,
      isHidden: true,
      consecutiveFailures: 3,
    });

    expect(activeHealthy).toBe(HEALTH_POLL_ACTIVE_MS);
    expect(idleHealthy).toBe(HEALTH_POLL_IDLE_MS);
    expect(idleHealthy).toBeGreaterThan(activeHealthy);
    expect(hiddenWithFailures).toBe(HEALTH_POLL_MAX_BACKOFF_MS);
  });

  it("applies capped exponential backoff on repeated degraded/offline checks", () => {
    const firstFailure = computeNextPollIntervalMs({
      state: "degraded",
      isIdle: false,
      isHidden: false,
      consecutiveFailures: 1,
    });
    const thirdFailure = computeNextPollIntervalMs({
      state: "degraded",
      isIdle: false,
      isHidden: false,
      consecutiveFailures: 3,
    });
    const manyFailures = computeNextPollIntervalMs({
      state: "offline",
      isIdle: false,
      isHidden: false,
      consecutiveFailures: 12,
    });

    expect(firstFailure).toBe(HEALTH_POLL_DEGRADED_MS);
    expect(thirdFailure).toBeGreaterThan(firstFailure);
    expect(manyFailures).toBe(HEALTH_POLL_MAX_BACKOFF_MS);
  });

  it("persists and loads last-known health state from localStorage", () => {
    const snapshot: ServerHealthSnapshot = {
      state: "degraded",
      version: "0.1.0",
      checkedAt: Date.now(),
      latencyMs: 120,
      dependencies: {
        soroban_rpc: { status: "down", error: "timeout" },
      },
      reason: "Soroban RPC is currently unreachable.",
    };

    saveCachedHealthSnapshot(snapshot);
    expect(window.localStorage.getItem(HEALTH_CACHE_KEY)).toBeTruthy();

    const loaded = loadCachedHealthSnapshot();
    expect(loaded).toEqual(snapshot);
  });
});

// ---------------------------------------------------------------------------
// Component rendering for healthy, degraded (RPC down), and offline states
// ---------------------------------------------------------------------------

describe("ServerStatusIndicator & ServerStatusBanner", () => {
  const healthySnapshot: ServerHealthSnapshot = {
    state: "healthy",
    version: "0.1.0",
    checkedAt: Date.now(),
    latencyMs: 30,
    dependencies: {
      redis: { status: "up", latency_ms: 2 },
      soroban_rpc: { status: "up", latency_ms: 25 },
      worker_queue: { status: "up", latency_ms: 1, depth: 0 },
    },
    reason: null,
  };

  const degradedRpcSnapshot: ServerHealthSnapshot = {
    state: "degraded",
    version: "0.1.0",
    checkedAt: Date.now(),
    latencyMs: 5000,
    dependencies: {
      redis: { status: "up", latency_ms: 3 },
      soroban_rpc: { status: "down", latency_ms: 5000, error: "HTTP 503" },
      worker_queue: { status: "up", latency_ms: 2, depth: 0 },
    },
    reason: "Soroban RPC is unreachable (HTTP 503).",
  };

  const offlineSnapshot: ServerHealthSnapshot = {
    state: "offline",
    version: null,
    checkedAt: Date.now(),
    latencyMs: null,
    dependencies: {},
    reason: "Failed to fetch",
  };

  it("renders healthy indicator dot without showing the degraded banner", () => {
    const wasm = {
      wasmAvailable: true,
      wasmLoaded: true,
      fallbackActive: false,
      wasmError: null,
    };
    const guidance = buildHealthGuidance(healthySnapshot, wasm);

    render(
      <div>
        <ServerStatusIndicator
          snapshot={healthySnapshot}
          wasm={wasm}
          guidance={guidance}
          isChecking={false}
          isIdle={false}
          pollIntervalMs={HEALTH_POLL_ACTIVE_MS}
          onRetry={vi.fn()}
        />
        <ServerStatusBanner
          snapshot={healthySnapshot}
          wasm={wasm}
          guidance={guidance}
          isChecking={false}
          onInspectStatus={vi.fn()}
          onRetry={vi.fn()}
        />
      </div>,
    );

    const indicator = screen.getByTestId("server-status-indicator");
    expect(indicator.getAttribute("data-health-state")).toBe("healthy");
    expect(screen.queryByTestId("server-status-banner")).toBeNull();
  });

  it("renders degraded (RPC down) indicator, banner with actionable guidance, and WASM fallback coordination", () => {
    const wasm = {
      wasmAvailable: true,
      wasmLoaded: true,
      fallbackActive: true,
      wasmError: null,
    };
    const guidance = buildHealthGuidance(degradedRpcSnapshot, wasm);
    const onInspect = vi.fn();

    render(
      <div>
        <ServerStatusIndicator
          snapshot={degradedRpcSnapshot}
          wasm={wasm}
          guidance={guidance}
          isChecking={false}
          isIdle={false}
          pollIntervalMs={HEALTH_POLL_DEGRADED_MS}
          onRetry={vi.fn()}
          open
        />
        <ServerStatusBanner
          snapshot={degradedRpcSnapshot}
          wasm={wasm}
          guidance={guidance}
          isChecking={false}
          onInspectStatus={onInspect}
          onRetry={vi.fn()}
        />
      </div>,
    );

    const indicator = screen.getByTestId("server-status-indicator");
    expect(indicator.getAttribute("data-health-state")).toBe("degraded");

    const banner = screen.getByTestId("server-status-banner");
    expect(banner.textContent).toContain("Soroban RPC unreachable");
    expect(banner.textContent).toContain("WASM fallback ready");

    // Status details section displays actionable guidance
    const details = screen.getByRole("region", { name: "Server status details" });
    expect(details.textContent).toContain("Switch networks");
    expect(details.textContent).toContain("raw XDR");

    fireEvent.click(screen.getByText(/View status & guidance/i));
    expect(onInspect).toHaveBeenCalledTimes(1);
  });

  it("renders offline alert banner with actionable guidance and retry action", () => {
    const wasm = {
      wasmAvailable: true,
      wasmLoaded: true,
      fallbackActive: true,
      wasmError: null,
    };
    const guidance = buildHealthGuidance(offlineSnapshot, wasm);
    const onRetry = vi.fn();

    render(
      <div>
        <ServerStatusIndicator
          snapshot={offlineSnapshot}
          wasm={wasm}
          guidance={guidance}
          isChecking={false}
          isIdle={false}
          pollIntervalMs={HEALTH_POLL_DEGRADED_MS}
          onRetry={onRetry}
          open
        />
        <ServerStatusBanner
          snapshot={offlineSnapshot}
          wasm={wasm}
          guidance={guidance}
          isChecking={false}
          onInspectStatus={vi.fn()}
          onRetry={onRetry}
        />
      </div>,
    );

    const banner = screen.getByRole("alert");
    expect(banner.getAttribute("data-health-state")).toBe("offline");
    expect(banner.textContent).toContain("Backend server offline");
    expect(banner.textContent).toContain("WASM fallback");

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Hook integration test: idle backoff switches poll interval when idle
// ---------------------------------------------------------------------------

function HealthHookHarness({
  fetcher,
  idleThresholdMs,
}: {
  fetcher: () => Promise<ServerHealthSnapshot>;
  idleThresholdMs: number;
}) {
  const health = useServerHealth({ fetcher, idleThresholdMs });
  return (
    <div>
      <span data-testid="hook-state">{health.snapshot.state}</span>
      <span data-testid="hook-idle">{String(health.isIdle)}</span>
      <span data-testid="hook-interval">{health.pollIntervalMs}</span>
    </div>
  );
}

describe("useServerHealth — idle polling backoff", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("transitions to idle and backs off polling interval after inactivity", async () => {
    const fetcher = vi.fn(async (): Promise<ServerHealthSnapshot> => ({
      state: "healthy",
      version: "0.1.0",
      checkedAt: Date.now(),
      latencyMs: 12,
      dependencies: {
        redis: { status: "up", latency_ms: 2 },
        soroban_rpc: { status: "up", latency_ms: 10 },
      },
      reason: null,
    }));

    render(<HealthHookHarness fetcher={fetcher} idleThresholdMs={5_000} />);

    // Initial poll fires immediately
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("hook-idle").textContent).toBe("false");
    expect(screen.getByTestId("hook-interval").textContent).toBe(
      String(HEALTH_POLL_ACTIVE_MS),
    );

    // Advance past idle threshold (5s) -> marks idle
    await act(async () => {
      vi.advanceTimersByTime(5_100);
    });
    expect(screen.getByTestId("hook-idle").textContent).toBe("true");

    // Advance to next scheduled poll (10s more = 15s total) -> next poll schedules idle interval (60s)
    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("hook-interval").textContent).toBe(
      String(HEALTH_POLL_IDLE_MS),
    );
  });
});
