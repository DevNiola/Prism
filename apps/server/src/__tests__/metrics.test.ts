import { describe, it, expect, beforeEach } from "vitest";
import { registry } from "../metrics/registry";

// Reset the registry before each test to avoid cross-test contamination.
beforeEach(() => {
  registry.reset();
});

describe("Metrics — counters", () => {
  it("increments from 0", () => {
    const c = registry.counter("grat_jobs_completed_total", "test");
    expect(c.get()).toBe(0);
    c.inc();
    expect(c.get()).toBe(1);
    c.inc(4);
    expect(c.get()).toBe(5);
  });

  it("wsFramesEmitted increments correctly", () => {
    const c = registry.counter("grat_ws_frames_emitted_total", "test");
    c.inc(10);
    expect(c.get()).toBe(10);
  });

  it("wsReconnects counter starts at 0", () => {
    const c = registry.counter("grat_ws_reconnects_total", "test");
    expect(c.get()).toBe(0);
  });

  it("jobsFailed by stage counter tracks independently", () => {
    const worker = registry.counter("grat_jobs_failed_total", "test", { stage: "worker" });
    const ai = registry.counter("grat_jobs_failed_total", "test", { stage: "ai" });
    worker.inc(3);
    ai.inc(1);
    expect(worker.get()).toBe(3);
    expect(ai.get()).toBe(1);
  });
});

describe("Metrics — gauges", () => {
  it("wsConnections gauge can be set, incremented, and decremented", () => {
    const g = registry.gauge("grat_ws_active_connections", "test");
    g.set(5);
    expect(g.get()).toBe(5);
    g.inc();
    expect(g.get()).toBe(6);
    g.dec();
    expect(g.get()).toBe(5);
    g.dec(5);
    expect(g.get()).toBe(0);
  });

  it("queueDepth gauge reflects backlog", () => {
    const g = registry.gauge("grat_queue_depth", "test", { queue: "replay", class: "default" });
    g.set(42);
    expect(g.get()).toBe(42);
  });
});

describe("Metrics — histogram", () => {
  it("records sum and count", () => {
    const h = registry.histogram("grat_job_duration_ms", "test", [100, 500, 1000]);
    h.observe(50);
    h.observe(200);
    h.observe(800);
    expect(h.getCount()).toBe(3);
    expect(h.getSum()).toBe(1050);
  });

  it("bucket counts are cumulative", () => {
    const h = registry.histogram("grat_test_hist", "test", [100, 500]);
    h.observe(50);   // <= 100 and <= 500
    h.observe(300);  // not <= 100, but <= 500
    h.observe(600);  // neither bucket
    const snap = registry.snapshot();
    expect(snap['grat_test_hist_bucket{le="100"}']).toBe(1);
    expect(snap['grat_test_hist_bucket{le="500"}']).toBe(2);
    expect(snap['grat_test_hist_bucket{le="+Inf"}']).toBe(3);
  });
});

describe("Metrics — Prometheus text format", () => {
  it("renders HELP and TYPE lines", () => {
    registry.counter("grat_test_counter", "A test counter");
    const text = registry.renderText();
    expect(text).toContain("# HELP grat_test_counter A test counter");
    expect(text).toContain("# TYPE grat_test_counter counter");
    expect(text).toContain("grat_test_counter 0");
  });

  it("renders labelled metrics correctly", () => {
    const c = registry.counter("grat_jobs_failed_total", "Failed jobs", { stage: "worker" });
    c.inc(7);
    const text = registry.renderText();
    expect(text).toContain('grat_jobs_failed_total{stage="worker"} 7');
  });

  it("includes all namespaced metrics", () => {
    registry.counter("grat_jobs_completed_total", "test");
    registry.gauge("grat_ws_active_connections", "test");
    registry.histogram("grat_job_duration_ms", "test", [100]);
    const text = registry.renderText();
    expect(text).toContain("grat_jobs_completed_total");
    expect(text).toContain("grat_ws_active_connections");
    expect(text).toContain("grat_job_duration_ms_sum");
  });
});

describe("Metrics — job lifecycle events", () => {
  it("emits completion counter on successful job", () => {
    const completed = registry.counter("grat_jobs_completed_total", "test");
    const duration = registry.histogram("grat_job_duration_ms", "test", [100, 500, 1000]);

    completed.inc();
    duration.observe(120);

    expect(completed.get()).toBe(1);
    expect(duration.getCount()).toBe(1);
    expect(duration.getSum()).toBe(120);
  });

  it("emits failure counter on failed job", () => {
    const failed = registry.counter("grat_jobs_failed_total", "test", { stage: "worker" });
    failed.inc();
    expect(failed.get()).toBe(1);
  });

  it("tracks WS connection lifecycle", () => {
    const conns = registry.gauge("grat_ws_active_connections", "test");
    const frames = registry.counter("grat_ws_frames_emitted_total", "test");

    // Client connects
    conns.inc();
    expect(conns.get()).toBe(1);

    // Server sends frames
    frames.inc(5);
    expect(frames.get()).toBe(5);

    // Client disconnects
    conns.dec();
    expect(conns.get()).toBe(0);
  });
});

describe("Metrics — snapshot", () => {
  it("snapshot returns a plain object with all current values", () => {
    registry.counter("grat_snap_test", "test").inc(3);
    const snap = registry.snapshot();
    expect(typeof snap).toBe("object");
    expect(snap["grat_snap_test"]).toBe(3);
  });
});
