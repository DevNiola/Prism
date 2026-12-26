import type { FastifyInstance } from "fastify";
import { config, getRedactedConfigDump } from "../config";
import { defaultRateLimiter } from "../middleware/rate-limiter";

export async function configRoutes(app: FastifyInstance) {
  /**
   * GET /api/config/diagnostics
   *
   * Returns a redacted snapshot of the active server configuration and its
   * declarative environment schema for support diagnostics. Secret fields and
   * embedded URL credentials are always replaced with `[REDACTED]`.
   */
  app.get(
    "/config/diagnostics",
    { preHandler: [defaultRateLimiter] },
    async (_request, reply) => {
      return reply
        .header("Cache-Control", "no-store")
        .send(getRedactedConfigDump(config));
    },
  );
}
