import type { FastifyInstance } from "fastify";
import {
  registry,
  replayQueueDepth,
  replayQueueActive,
  replayQueueFailed,
  replayQueueDepthByClass,
  replayQueueActiveByClass,
  aiBudgetHourlyRemaining,
  aiBudgetDailyRemaining,
  aiConcurrentActive,
  cacheHitsTotal,
  cacheMissesTotal,
} from "../metrics";
import {
  REPLAY_PRIORITY_CLASSES,
  getQueueDepthByClass,
} from "../workers/queue";
import { getBudgetStatus } from "../budget/tracker";
import { getCacheStats } from "../cache/manager";

export async function metricsRoutes(app: FastifyInstance) {
  /**
   * GET /v1/metrics
   * Returns Prometheus-format metrics for scraping.
   * Scrapes per-class queue depth, aggregate queue totals, budget gauges, and
   * cache counters before responding so values are always current.
   */
  app.get("/v1/metrics", async (_request, reply) => {
    // Refresh aggregate and per-priority-class queue depth gauges
    try {
      const byClass = await getQueueDepthByClass();
      let totalWaiting = 0;
      let totalActive = 0;
      let totalFailed = 0;

      for (const cls of REPLAY_PRIORITY_CLASSES) {
        const counts = byClass[cls];
        replayQueueDepthByClass.set({ priority_class: cls }, counts.waiting);
        replayQueueActiveByClass.set({ priority_class: cls }, counts.active);
        totalWaiting += counts.waiting;
        totalActive += counts.active;
        totalFailed += counts.failed;
      }

      replayQueueDepth.set(totalWaiting);
      replayQueueActive.set(totalActive);
      replayQueueFailed.set(totalFailed);
    } catch {
      // Non-fatal: stale gauge values are better than a 500
    }

    // Refresh budget gauges
    try {
      const budget = await getBudgetStatus();
      aiBudgetHourlyRemaining.set(budget.hourly_remaining);
      aiBudgetDailyRemaining.set(budget.daily_remaining);
      aiConcurrentActive.set(budget.concurrent_active);
    } catch {
      // Non-fatal
    }

    // Sync cache counters (prom-client counters are already incremented in
    // manager.ts via the exported counter objects — we expose the snapshot
    // from getCacheStats() as a one-time sync for gauges, but the counters
    // are driven by the instrumented cache layer directly)
    const cacheStats = getCacheStats();
    // Note: cacheHitsTotal / cacheMissesTotal are Counters driven by the
    // cache manager instrumentation — getCacheStats() is exposed
    // for informational purposes only here.
    void cacheStats;
    void cacheHitsTotal;
    void cacheMissesTotal;

    // Refresh RPC circuit-breaker gauge from the shared client's snapshot
    try {
      rpcBreakerState.set(
        sorobanRpc.snapshot().state === "closed"
          ? 0
          : sorobanRpc.snapshot().state === "half-open"
          ? 1
          : 2,
      );
    } catch {
      // Non-fatal
    }

    const metricsOutput = await registry.metrics();
    return reply
      .header("Content-Type", registry.contentType)
      .send(metricsOutput);
  });
}
