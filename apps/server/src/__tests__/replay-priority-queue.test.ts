/**
 * Tests for replay queue priority classes, weighted fair scheduling,
 * starvation prevention, load ordering, and per-class metrics exposure.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  DEFAULT_CLASS_WEIGHTS,
  DEFAULT_STARVATION_MAX_DEFERRALS,
  DEFAULT_STARVATION_MAX_WAIT_MS,
  DEFAULT_WORKER_CONCURRENCY,
  FairSlotCoordinator,
  REPLAY_PRIORITY_CLASSES,
  WeightedFairScheduler,
  loadReplaySchedulerConfig,
  normalizePriorityClass,
  type ReplayPriorityClass,
} from "../workers/scheduler";

// ---------------------------------------------------------------------------
// Configuration & priority class helpers
// ---------------------------------------------------------------------------
describe("Replay scheduler configuration", () => {
  it("loads sensible defaults when environment variables are unset", () => {
    const cfg = loadReplaySchedulerConfig({});
    expect(cfg).toEqual({
      concurrency: DEFAULT_WORKER_CONCURRENCY,
      weights: DEFAULT_CLASS_WEIGHTS,
      starvationMaxWaitMs: DEFAULT_STARVATION_MAX_WAIT_MS,
      starvationMaxDeferrals: DEFAULT_STARVATION_MAX_DEFERRALS,
    });
  });

  it("parses custom concurrency, class weights, and starvation knobs", () => {
    const cfg = loadReplaySchedulerConfig({
      REPLAY_WORKER_CONCURRENCY: "8",
      REPLAY_WEIGHT_INTERACTIVE: "10",
      REPLAY_WEIGHT_BATCH: "4",
      REPLAY_WEIGHT_MAINTENANCE: "2",
      REPLAY_STARVATION_MAX_WAIT_MS: "15000",
      REPLAY_STARVATION_MAX_DEFERRALS: "6",
    });

    expect(cfg).toEqual({
      concurrency: 8,
      weights: { interactive: 10, batch: 4, maintenance: 2 },
      starvationMaxWaitMs: 15_000,
      starvationMaxDeferrals: 6,
    });
  });

  it("rejects invalid non-positive configuration values", () => {
    expect(() =>
      loadReplaySchedulerConfig({ REPLAY_WORKER_CONCURRENCY: "0" }),
    ).toThrow(/REPLAY_WORKER_CONCURRENCY/);

    expect(() =>
      loadReplaySchedulerConfig({ REPLAY_WEIGHT_BATCH: "-2" }),
    ).toThrow(/REPLAY_WEIGHT_BATCH/);

    expect(() =>
      loadReplaySchedulerConfig({ REPLAY_STARVATION_MAX_WAIT_MS: "50" }),
    ).toThrow(/REPLAY_STARVATION_MAX_WAIT_MS/);
  });

  it("normalizes priority classes and defaults unknown values to interactive", () => {
    expect(normalizePriorityClass("interactive")).toBe("interactive");
    expect(normalizePriorityClass("BATCH")).toBe("batch");
    expect(normalizePriorityClass(" Maintenance ")).toBe("maintenance");
    expect(normalizePriorityClass("unknown")).toBe("interactive");
    expect(normalizePriorityClass(undefined)).toBe("interactive");
  });
});

// ---------------------------------------------------------------------------
// Weighted fair scheduling proportions
// ---------------------------------------------------------------------------
describe("WeightedFairScheduler — weighted fair proportions", () => {
  it("dispatches jobs in 6:3:1 proportions over a full round under simultaneous backlog", () => {
    const scheduler = new WeightedFairScheduler<string>({
      concurrency: 1,
      weights: { interactive: 6, batch: 3, maintenance: 1 },
      starvationMaxWaitMs: 60_000,
      starvationMaxDeferrals: 100,
    });

    const baseTime = 1_000_000;
    for (let i = 0; i < 20; i++) {
      scheduler.enqueue(`int-${i}`, "interactive", baseTime);
      scheduler.enqueue(`bat-${i}`, "batch", baseTime);
      scheduler.enqueue(`mnt-${i}`, "maintenance", baseTime);
    }

    const counts: Record<ReplayPriorityClass, number> = {
      interactive: 0,
      batch: 0,
      maintenance: 0,
    };

    // Run 2 full rounds (20 dispatches)
    for (let step = 0; step < 20; step++) {
      const next = scheduler.dequeue(baseTime + step);
      expect(next).not.toBeNull();
      counts[next!.priorityClass] += 1;
      scheduler.complete(next!.priorityClass);
    }

    expect(counts.interactive).toBe(12);
    expect(counts.batch).toBe(6);
    expect(counts.maintenance).toBe(2);
  });

  it("enforces global concurrency cap across all priority lanes", () => {
    const scheduler = new WeightedFairScheduler<string>({ concurrency: 2 });
    const now = 1_000_000;

    scheduler.enqueue("i1", "interactive", now);
    scheduler.enqueue("b1", "batch", now);
    scheduler.enqueue("m1", "maintenance", now);

    const first = scheduler.dequeue(now);
    const second = scheduler.dequeue(now);
    const blocked = scheduler.dequeue(now);

    expect(first?.priorityClass).toBe("interactive");
    expect(second?.priorityClass).toBe("batch");
    expect(blocked).toBeNull();
    expect(scheduler.getTotalActive()).toBe(2);

    scheduler.complete(first!.priorityClass);
    const third = scheduler.dequeue(now);
    expect(third?.priorityClass).toBe("maintenance");
  });
});

// ---------------------------------------------------------------------------
// Starvation prevention
// ---------------------------------------------------------------------------
describe("WeightedFairScheduler — starvation prevention", () => {
  it("promotes waiting maintenance jobs once deferral threshold is reached under continuous interactive flood", () => {
    const scheduler = new WeightedFairScheduler<string>({
      concurrency: 1,
      weights: { interactive: 50, batch: 10, maintenance: 1 },
      starvationMaxWaitMs: 600_000,
      starvationMaxDeferrals: 5,
    });

    const baseTime = 2_000_000;
    scheduler.enqueue("maint-1", "maintenance", baseTime);

    const dispatchedClasses: ReplayPriorityClass[] = [];
    let promotedMaintenance = false;

    for (let i = 0; i < 10; i++) {
      // Continuously flood interactive jobs before every dispatch
      scheduler.enqueue(`int-${i}`, "interactive", baseTime + i);
      const next = scheduler.dequeue(baseTime + i);
      expect(next).not.toBeNull();
      dispatchedClasses.push(next!.priorityClass);
      if (next!.priorityClass === "maintenance" && next!.promotedForStarvation) {
        promotedMaintenance = true;
      }
      scheduler.complete(next!.priorityClass);
    }

    expect(promotedMaintenance).toBe(true);
    expect(dispatchedClasses).toContain("maintenance");
    expect(scheduler.getSnapshot(baseTime + 10).maintenance.starvedPromotions).toBe(1);
  });

  it("promotes aged lower-priority jobs once wait time exceeds starvationMaxWaitMs", () => {
    const scheduler = new WeightedFairScheduler<string>({
      concurrency: 1,
      weights: { interactive: 100, batch: 10, maintenance: 1 },
      starvationMaxWaitMs: 5_000,
      starvationMaxDeferrals: 100,
    });

    const t0 = 5_000_000;
    scheduler.enqueue("old-batch", "batch", t0);
    scheduler.enqueue("fresh-interactive", "interactive", t0 + 5_500);

    const next = scheduler.dequeue(t0 + 6_000);
    expect(next).not.toBeNull();
    expect(next!.item).toBe("old-batch");
    expect(next!.priorityClass).toBe("batch");
    expect(next!.promotedForStarvation).toBe(true);
    expect(next!.waitTimeMs).toBe(6_000);
  });
});

// ---------------------------------------------------------------------------
// Load test: interactive completes ahead of queued batch jobs & zero starvation
// ---------------------------------------------------------------------------
describe("FairSlotCoordinator — load test", () => {
  it("completes interactive jobs ahead of a deep backlog of queued batch jobs", async () => {
    const coordinator = new FairSlotCoordinator({
      concurrency: 2,
      weights: { interactive: 6, batch: 3, maintenance: 1 },
      starvationMaxWaitMs: 30_000,
      starvationMaxDeferrals: 10,
    });

    const completionOrder: Array<{ id: string; cls: ReplayPriorityClass }> = [];
    let peakActive = 0;
    let currentActive = 0;

    const runWork = async (id: string, cls: ReplayPriorityClass, delayMs: number) => {
      return coordinator.run(cls, async () => {
        currentActive += 1;
        if (currentActive > peakActive) {
          peakActive = currentActive;
        }
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        currentActive -= 1;
        completionOrder.push({ id, cls });
      });
    };

    // Enqueue 14 batch jobs first to saturate the worker pool
    const batchTasks = Array.from({ length: 14 }, (_, i) =>
      runWork(`batch-${i}`, "batch", 5),
    );

    // Enqueue 4 interactive jobs immediately after batch backlog has formed
    const interactiveTasks = Array.from({ length: 4 }, (_, i) =>
      runWork(`interactive-${i}`, "interactive", 5),
    );

    await Promise.all([...batchTasks, ...interactiveTasks]);

    expect(peakActive).toBeLessThanOrEqual(2);
    expect(completionOrder).toHaveLength(18);

    // Compute average completion index for interactive vs batch jobs
    const interactiveIndices = completionOrder
      .map((entry, idx) => (entry.cls === "interactive" ? idx : -1))
      .filter((idx) => idx >= 0);
    const batchIndices = completionOrder
      .map((entry, idx) => (entry.cls === "batch" ? idx : -1))
      .filter((idx) => idx >= 0);

    const avgInteractivePos =
      interactiveIndices.reduce((a, b) => a + b, 0) / interactiveIndices.length;
    const avgBatchPos =
      batchIndices.reduce((a, b) => a + b, 0) / batchIndices.length;

    // Interactive jobs must finish significantly earlier than the queued batch backlog
    expect(avgInteractivePos).toBeLessThan(avgBatchPos);
    // All interactive jobs should finish well before the tail of the batch queue
    expect(Math.max(...interactiveIndices)).toBeLessThan(10);
  });

  it("never starves batch or maintenance classes under sustained interactive load", async () => {
    const coordinator = new FairSlotCoordinator({
      concurrency: 2,
      weights: { interactive: 4, batch: 2, maintenance: 1 },
      starvationMaxWaitMs: 1_000,
      starvationMaxDeferrals: 4,
    });

    const completedByClass: Record<ReplayPriorityClass, number> = {
      interactive: 0,
      batch: 0,
      maintenance: 0,
    };

    const tasks: Promise<void>[] = [];
    for (let i = 0; i < 16; i++) {
      tasks.push(
        coordinator.run("interactive", async () => {
          await new Promise((r) => setTimeout(r, 2));
          completedByClass.interactive += 1;
        }),
      );
    }
    for (let i = 0; i < 6; i++) {
      tasks.push(
        coordinator.run("batch", async () => {
          await new Promise((r) => setTimeout(r, 2));
          completedByClass.batch += 1;
        }),
      );
    }
    for (let i = 0; i < 4; i++) {
      tasks.push(
        coordinator.run("maintenance", async () => {
          await new Promise((r) => setTimeout(r, 2));
          completedByClass.maintenance += 1;
        }),
      );
    }

    await Promise.all(tasks);

    expect(completedByClass).toEqual({
      interactive: 16,
      batch: 6,
      maintenance: 4,
    });
  });
});

// ---------------------------------------------------------------------------
// Metrics exposure (per-class depth, active count, wait times, promotions)
// ---------------------------------------------------------------------------
describe("WeightedFairScheduler — per-class depth & wait-time metrics", () => {
  const onDepthChange = vi.fn();
  const onActiveChange = vi.fn();
  const onDequeue = vi.fn();

  beforeEach(() => {
    onDepthChange.mockReset();
    onActiveChange.mockReset();
    onDequeue.mockReset();
  });

  it("emits per-class depth, active, and wait-time observations for all classes", () => {
    const scheduler = new WeightedFairScheduler<string>(
      {
        concurrency: 3,
        weights: { interactive: 2, batch: 1, maintenance: 1 },
        starvationMaxWaitMs: 5_000,
        starvationMaxDeferrals: 10,
      },
      { onDepthChange, onActiveChange, onDequeue },
    );

    const t0 = 10_000;
    scheduler.enqueue("i1", "interactive", t0);
    scheduler.enqueue("b1", "batch", t0 + 100);
    scheduler.enqueue("m1", "maintenance", t0 + 200);

    // Depth gauge callbacks recorded on enqueue
    expect(onDepthChange).toHaveBeenCalledWith("interactive", 1);
    expect(onDepthChange).toHaveBeenCalledWith("batch", 1);
    expect(onDepthChange).toHaveBeenCalledWith("maintenance", 1);

    const d1 = scheduler.dequeue(t0 + 500);
    const d2 = scheduler.dequeue(t0 + 700);
    const d3 = scheduler.dequeue(t0 + 1_000);

    expect(d1?.waitTimeMs).toBe(500);
    expect(d2?.waitTimeMs).toBe(600);
    expect(d3?.waitTimeMs).toBe(800);

    expect(onDequeue).toHaveBeenCalledWith("interactive", 500, false);
    expect(onDequeue).toHaveBeenCalledWith("batch", 600, false);
    expect(onDequeue).toHaveBeenCalledWith("maintenance", 800, false);

    // Verify snapshot exposes per-class wait statistics and depths
    const snapshot = scheduler.getSnapshot(t0 + 1_000);
    for (const cls of REPLAY_PRIORITY_CLASSES) {
      expect(snapshot[cls].depth).toBe(0);
      expect(snapshot[cls].active).toBe(1);
      expect(snapshot[cls].dispatched).toBe(1);
      expect(snapshot[cls].avgWaitMs).toBeGreaterThan(0);
    }

    scheduler.complete("interactive");
    scheduler.complete("batch");
    scheduler.complete("maintenance");

    expect(onActiveChange).toHaveBeenLastCalledWith("maintenance", 0);
  });
});
