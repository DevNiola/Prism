/**
 * Weighted fair scheduling with priority lanes and starvation prevention for
 * the replay worker queue.
 *
 * Priority order (highest to lowest):
 *   1. interactive  — user-initiated interactive decode/replay requests
 *   2. batch        — background batch replay jobs
 *   3. maintenance  — low-priority housekeeping / backfill replays
 *
 * Scheduling policy:
 *   - Within each scheduling round, classes receive weighted dispatch credits
 *     (`interactive > batch > maintenance`, default 6 : 3 : 1).
 *   - Higher-priority classes with remaining round credit are always dispatched
 *     first so interactive jobs complete ahead of queued batch jobs under load.
 *   - Once a higher-priority class exhausts its round credit, waiting lower
 *     classes receive their fair share before credits replenish.
 *   - Dual starvation prevention guarantees no class waits indefinitely:
 *     any non-empty class whose head job exceeds `starvationMaxWaitMs` OR whose
 *     `deferralCount` reaches `starvationMaxDeferrals` is promoted immediately.
 */

// ---------------------------------------------------------------------------
// Priority classes & defaults
// ---------------------------------------------------------------------------

export const REPLAY_PRIORITY_CLASSES = [
  "interactive",
  "batch",
  "maintenance",
] as const;

export type ReplayPriorityClass = (typeof REPLAY_PRIORITY_CLASSES)[number];

/**
 * Numeric BullMQ priority per class (lower number = higher priority in BullMQ).
 */
export const PRIORITY_CLASS_BULLMQ_PRIORITY: Record<
  ReplayPriorityClass,
  number
> = {
  interactive: 1,
  batch: 5,
  maintenance: 10,
};

export const DEFAULT_WORKER_CONCURRENCY = 4;

export const DEFAULT_CLASS_WEIGHTS: Record<ReplayPriorityClass, number> = {
  interactive: 6,
  batch: 3,
  maintenance: 1,
};

/** Max wait time (ms) before a lower-priority job is promoted to prevent starvation. */
export const DEFAULT_STARVATION_MAX_WAIT_MS = 30_000;

/** Max higher-priority dispatches before a waiting lower-priority class gets a turn. */
export const DEFAULT_STARVATION_MAX_DEFERRALS = 10;

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface ReplaySchedulerConfig {
  /** Maximum concurrent replay jobs across all priority classes. */
  concurrency: number;
  /** Per-class weighted fair scheduling credits per round. */
  weights: Record<ReplayPriorityClass, number>;
  /** Aging threshold (ms) after which a queued job is promoted ahead of newer work. */
  starvationMaxWaitMs: number;
  /** Maximum consecutive deferrals before a waiting class is guaranteed dispatch. */
  starvationMaxDeferrals: number;
}

function parsePositiveInt(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
  min = 1,
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(
      `Invalid ${name}: expected an integer >= ${min}, got "${raw}"`,
    );
  }
  return value;
}

/**
 * Loads and validates replay worker concurrency, class weights, and starvation
 * prevention thresholds from environment variables.
 */
export function loadReplaySchedulerConfig(
  env: Record<string, string | undefined> = process.env,
): ReplaySchedulerConfig {
  return {
    concurrency: parsePositiveInt(
      env,
      "REPLAY_WORKER_CONCURRENCY",
      DEFAULT_WORKER_CONCURRENCY,
      1,
    ),
    weights: {
      interactive: parsePositiveInt(
        env,
        "REPLAY_WEIGHT_INTERACTIVE",
        DEFAULT_CLASS_WEIGHTS.interactive,
        1,
      ),
      batch: parsePositiveInt(
        env,
        "REPLAY_WEIGHT_BATCH",
        DEFAULT_CLASS_WEIGHTS.batch,
        1,
      ),
      maintenance: parsePositiveInt(
        env,
        "REPLAY_WEIGHT_MAINTENANCE",
        DEFAULT_CLASS_WEIGHTS.maintenance,
        1,
      ),
    },
    starvationMaxWaitMs: parsePositiveInt(
      env,
      "REPLAY_STARVATION_MAX_WAIT_MS",
      DEFAULT_STARVATION_MAX_WAIT_MS,
      100,
    ),
    starvationMaxDeferrals: parsePositiveInt(
      env,
      "REPLAY_STARVATION_MAX_DEFERRALS",
      DEFAULT_STARVATION_MAX_DEFERRALS,
      1,
    ),
  };
}

/**
 * Normalizes an arbitrary priority class value into a valid
 * `ReplayPriorityClass`, defaulting to `"interactive"`.
 */
export function normalizePriorityClass(value?: unknown): ReplayPriorityClass {
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (
      normalized === "interactive" ||
      normalized === "batch" ||
      normalized === "maintenance"
    ) {
      return normalized;
    }
  }
  return "interactive";
}

// ---------------------------------------------------------------------------
// Scheduler types
// ---------------------------------------------------------------------------

export interface SchedulerMetricsHook {
  onDepthChange?: (priorityClass: ReplayPriorityClass, depth: number) => void;
  onActiveChange?: (priorityClass: ReplayPriorityClass, active: number) => void;
  onDequeue?: (
    priorityClass: ReplayPriorityClass,
    waitTimeMs: number,
    promotedForStarvation: boolean,
  ) => void;
}

interface ScheduledEntry<T> {
  item: T;
  priorityClass: ReplayPriorityClass;
  enqueuedAt: number;
}

export interface DequeuedEntry<T> {
  item: T;
  priorityClass: ReplayPriorityClass;
  enqueuedAt: number;
  dequeuedAt: number;
  waitTimeMs: number;
  promotedForStarvation: boolean;
}

export interface PriorityClassStats {
  depth: number;
  active: number;
  dispatched: number;
  starvedPromotions: number;
  deferrals: number;
  oldestWaitMs: number;
  avgWaitMs: number;
  maxWaitMs: number;
}

export type SchedulerSnapshot = Record<ReplayPriorityClass, PriorityClassStats>;

interface WaitStats {
  count: number;
  totalMs: number;
  maxMs: number;
}

// ---------------------------------------------------------------------------
// WeightedFairScheduler
// ---------------------------------------------------------------------------

export class WeightedFairScheduler<T> {
  private readonly config: ReplaySchedulerConfig;
  private readonly metricsHook?: SchedulerMetricsHook;

  private readonly lanes: Record<ReplayPriorityClass, ScheduledEntry<T>[]> = {
    interactive: [],
    batch: [],
    maintenance: [],
  };

  private readonly remainingBudget: Record<ReplayPriorityClass, number>;

  private readonly deferrals: Record<ReplayPriorityClass, number> = {
    interactive: 0,
    batch: 0,
    maintenance: 0,
  };

  private readonly active: Record<ReplayPriorityClass, number> = {
    interactive: 0,
    batch: 0,
    maintenance: 0,
  };

  private readonly dispatched: Record<ReplayPriorityClass, number> = {
    interactive: 0,
    batch: 0,
    maintenance: 0,
  };

  private readonly starvedPromotions: Record<ReplayPriorityClass, number> = {
    interactive: 0,
    batch: 0,
    maintenance: 0,
  };

  private readonly waitStats: Record<ReplayPriorityClass, WaitStats> = {
    interactive: { count: 0, totalMs: 0, maxMs: 0 },
    batch: { count: 0, totalMs: 0, maxMs: 0 },
    maintenance: { count: 0, totalMs: 0, maxMs: 0 },
  };

  constructor(
    config: Partial<ReplaySchedulerConfig> = {},
    metricsHook?: SchedulerMetricsHook,
  ) {
    this.config = {
      concurrency: config.concurrency ?? DEFAULT_WORKER_CONCURRENCY,
      weights: {
        interactive:
          config.weights?.interactive ?? DEFAULT_CLASS_WEIGHTS.interactive,
        batch: config.weights?.batch ?? DEFAULT_CLASS_WEIGHTS.batch,
        maintenance:
          config.weights?.maintenance ?? DEFAULT_CLASS_WEIGHTS.maintenance,
      },
      starvationMaxWaitMs:
        config.starvationMaxWaitMs ?? DEFAULT_STARVATION_MAX_WAIT_MS,
      starvationMaxDeferrals:
        config.starvationMaxDeferrals ?? DEFAULT_STARVATION_MAX_DEFERRALS,
    };

    if (this.config.concurrency < 1) {
      throw new Error("Scheduler concurrency must be at least 1");
    }

    for (const cls of REPLAY_PRIORITY_CLASSES) {
      if (this.config.weights[cls] < 1) {
        throw new Error(`Scheduler weight for '${cls}' must be at least 1`);
      }
    }

    this.remainingBudget = {
      interactive: this.config.weights.interactive,
      batch: this.config.weights.batch,
      maintenance: this.config.weights.maintenance,
    };
    this.metricsHook = metricsHook;
  }

  public getConfig(): ReplaySchedulerConfig {
    return {
      ...this.config,
      weights: { ...this.config.weights },
    };
  }

  /** Enqueue an item into the specified priority class lane. */
  public enqueue(
    item: T,
    priorityClass: ReplayPriorityClass = "interactive",
    enqueuedAt: number = Date.now(),
  ): void {
    const lane = this.lanes[priorityClass];
    lane.push({ item, priorityClass, enqueuedAt });
    this.metricsHook?.onDepthChange?.(priorityClass, lane.length);
  }

  /**
   * Selects and removes the next eligible item according to:
   *  1. Global concurrency limit
   *  2. Anti-starvation aging / deferral promotion
   *  3. Priority-ordered weighted fair scheduling
   */
  public dequeue(now: number = Date.now()): DequeuedEntry<T> | null {
    if (this.getTotalActive() >= this.config.concurrency) {
      return null;
    }

    const nonEmpty = REPLAY_PRIORITY_CLASSES.filter(
      (cls) => this.lanes[cls].length > 0,
    );
    if (nonEmpty.length === 0) {
      return null;
    }

    let selected: ReplayPriorityClass | null = null;
    let promotedForStarvation = false;

    // 1. Starvation prevention: promote any class whose head job has waited
    //    longer than `starvationMaxWaitMs` or exceeded `starvationMaxDeferrals`.
    const starved = nonEmpty.filter((cls) => {
      const head = this.lanes[cls][0];
      const waitedMs = now - head.enqueuedAt;
      return (
        waitedMs >= this.config.starvationMaxWaitMs ||
        this.deferrals[cls] >= this.config.starvationMaxDeferrals
      );
    });

    if (starved.length > 0) {
      starved.sort((a, b) => {
        const waitDiff =
          now - this.lanes[b][0].enqueuedAt - (now - this.lanes[a][0].enqueuedAt);
        if (waitDiff !== 0) return waitDiff;
        return this.deferrals[b] - this.deferrals[a];
      });
      selected = starved[0];
      promotedForStarvation = true;
    } else {
      // 2. Priority-ordered weighted fair scheduling: pick the highest-priority
      //    non-empty class that still has budget in the current round.
      selected =
        nonEmpty.find((cls) => this.remainingBudget[cls] > 0) ?? null;

      if (selected === null) {
        // Replenish round credits for all classes and pick highest-priority non-empty.
        for (const cls of REPLAY_PRIORITY_CLASSES) {
          this.remainingBudget[cls] = this.config.weights[cls];
        }
        selected = nonEmpty[0];
      }

      this.remainingBudget[selected] = Math.max(
        0,
        this.remainingBudget[selected] - 1,
      );
    }

    const entry = this.lanes[selected].shift();
    if (!entry) {
      return null;
    }
    const waitTimeMs = Math.max(0, now - entry.enqueuedAt);

    // Update starvation deferral counters
    this.deferrals[selected] = 0;
    for (const cls of nonEmpty) {
      if (cls !== selected && this.lanes[cls].length > 0) {
        this.deferrals[cls] += 1;
      }
    }

    // Update accounting & metrics
    this.active[selected] += 1;
    this.dispatched[selected] += 1;
    if (promotedForStarvation) {
      this.starvedPromotions[selected] += 1;
    }

    const stats = this.waitStats[selected];
    stats.count += 1;
    stats.totalMs += waitTimeMs;
    if (waitTimeMs > stats.maxMs) {
      stats.maxMs = waitTimeMs;
    }

    this.metricsHook?.onDepthChange?.(selected, this.lanes[selected].length);
    this.metricsHook?.onActiveChange?.(selected, this.active[selected]);
    this.metricsHook?.onDequeue?.(selected, waitTimeMs, promotedForStarvation);

    return {
      item: entry.item,
      priorityClass: selected,
      enqueuedAt: entry.enqueuedAt,
      dequeuedAt: now,
      waitTimeMs,
      promotedForStarvation,
    };
  }

  /** Marks an active job in the given class as completed, freeing one concurrency slot. */
  public complete(priorityClass: ReplayPriorityClass): void {
    this.active[priorityClass] = Math.max(0, this.active[priorityClass] - 1);
    this.metricsHook?.onActiveChange?.(priorityClass, this.active[priorityClass]);
  }

  public getDepth(priorityClass: ReplayPriorityClass): number {
    return this.lanes[priorityClass].length;
  }

  public getTotalDepth(): number {
    return (
      this.lanes.interactive.length +
      this.lanes.batch.length +
      this.lanes.maintenance.length
    );
  }

  public getActive(priorityClass: ReplayPriorityClass): number {
    return this.active[priorityClass];
  }

  public getTotalActive(): number {
    return (
      this.active.interactive + this.active.batch + this.active.maintenance
    );
  }

  public getSnapshot(now: number = Date.now()): SchedulerSnapshot {
    const buildClassStats = (cls: ReplayPriorityClass): PriorityClassStats => {
      const lane = this.lanes[cls];
      const oldestWaitMs =
        lane.length > 0 ? Math.max(0, now - lane[0].enqueuedAt) : 0;
      const ws = this.waitStats[cls];
      return {
        depth: lane.length,
        active: this.active[cls],
        dispatched: this.dispatched[cls],
        starvedPromotions: this.starvedPromotions[cls],
        deferrals: this.deferrals[cls],
        oldestWaitMs,
        avgWaitMs: ws.count > 0 ? ws.totalMs / ws.count : 0,
        maxWaitMs: ws.maxMs,
      };
    };

    return {
      interactive: buildClassStats("interactive"),
      batch: buildClassStats("batch"),
      maintenance: buildClassStats("maintenance"),
    };
  }
}

// ---------------------------------------------------------------------------
// FairSlotCoordinator — async concurrency & priority gate for worker lanes
// ---------------------------------------------------------------------------

export interface AcquiredSlot {
  priorityClass: ReplayPriorityClass;
  waitTimeMs: number;
  promotedForStarvation: boolean;
  release: () => void;
}

interface PendingWaiter {
  resolve: (slot: AcquiredSlot) => void;
}

/**
 * Coordinates execution slots across priority lanes using
 * `WeightedFairScheduler`. Workers acquire a slot before running replay logic
 * and release it on completion, ensuring interactive jobs preempt queued batch
 * jobs while guaranteeing fair progress and anti-starvation for all classes.
 */
export class FairSlotCoordinator {
  private readonly scheduler: WeightedFairScheduler<PendingWaiter>;

  constructor(
    config: Partial<ReplaySchedulerConfig> = {},
    metricsHook?: SchedulerMetricsHook,
  ) {
    this.scheduler = new WeightedFairScheduler<PendingWaiter>(
      config,
      metricsHook,
    );
  }

  public getConfig(): ReplaySchedulerConfig {
    return this.scheduler.getConfig();
  }

  public getSnapshot(now: number = Date.now()): SchedulerSnapshot {
    return this.scheduler.getSnapshot(now);
  }

  public acquire(
    priorityClass: ReplayPriorityClass = "interactive",
    enqueuedAt: number = Date.now(),
  ): Promise<AcquiredSlot> {
    return new Promise<AcquiredSlot>((resolve) => {
      this.scheduler.enqueue({ resolve }, priorityClass, enqueuedAt);
      this.drain();
    });
  }

  public async run<R>(
    priorityClass: ReplayPriorityClass,
    task: (slot: AcquiredSlot) => Promise<R>,
    enqueuedAt: number = Date.now(),
  ): Promise<R> {
    const slot = await this.acquire(priorityClass, enqueuedAt);
    try {
      return await task(slot);
    } finally {
      slot.release();
    }
  }

  private drain(): void {
    for (
      let next = this.scheduler.dequeue();
      next !== null;
      next = this.scheduler.dequeue()
    ) {
      const dequeued = next;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        this.scheduler.complete(dequeued.priorityClass);
        this.drain();
      };

      dequeued.item.resolve({
        priorityClass: dequeued.priorityClass,
        waitTimeMs: dequeued.waitTimeMs,
        promotedForStarvation: dequeued.promotedForStarvation,
        release,
      });
    }
  }
}
