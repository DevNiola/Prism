import type { FastifyInstance } from "fastify";
import { registry } from "../metrics";

/**
 * GET /metrics
 *
 * Prometheus text-format scrape endpoint. Cheap and stable — just serialises
 * the in-process registry; no I/O.
 */
export async function metricsRoutes(app: FastifyInstance) {
  app.get("/metrics", async (_request, reply) => {
    const text = registry.renderText();
    reply
      .header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
      .send(text);
  });

  /**
   * GET /metrics/json
   *
   * JSON snapshot — useful for dashboards that consume JSON (e.g. Grafana
   * SimpleJSON plugin) and for integration tests.
   */
  app.get("/metrics/json", async () => {
    return registry.snapshot();
  });
}
