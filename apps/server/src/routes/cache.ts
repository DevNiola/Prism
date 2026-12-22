import type { FastifyInstance } from "fastify";
import {
  clearAll,
  getHitMissRatio,
  invalidateByKey,
  invalidateByTag,
  invalidateByTxHash,
} from "../cache/manager";

function isAdmin(request: {
  headers: { authorization?: string | string[] | undefined };
}): boolean {
  const adminToken = process.env.ADMIN_CACHE_TOKEN;
  return (
    typeof adminToken === "string" &&
    adminToken.length > 0 &&
    typeof request.headers.authorization === "string" &&
    request.headers.authorization === `Bearer ${adminToken}`
  );
}

async function requireAdmin(request: any, reply: any) {
  if (!isAdmin(request)) {
    return reply.status(process.env.ADMIN_CACHE_TOKEN ? 403 : 503).send({
      error: process.env.ADMIN_CACHE_TOKEN
        ? "Admin authentication required"
        : "Admin cache invalidation is not configured",
    });
  }
}

export async function cacheRoutes(app: FastifyInstance) {
  app.delete(
    "/cache/:key",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { key } = request.params as { key: string };
      if (!key) {
        return reply.status(400).send({ error: "Cache key is required" });
      }

      const invalidated = await invalidateByKey(key);
      request.log.info(
        { key, invalidated, request_id: request.id },
        "Manual cache invalidation requested",
      );

      return {
        status: invalidated ? "invalidated" : "not_found",
        key,
        success: invalidated,
      };
    },
  );

  app.post<{ Params: { tag: string } }>(
    "/cache/tags/:tag/invalidate",
    { preHandler: requireAdmin },
    async (request) => {
      const removed = await invalidateByTag(request.params.tag);
      return { invalidated: removed, tag: request.params.tag };
    },
  );

  app.delete<{ Params: { txHash: string } }>(
    "/cache/tx/:txHash",
    { preHandler: requireAdmin },
    async (request) => {
      const removed = await invalidateByTxHash(request.params.txHash);
      return { invalidated: removed, tx_hash: request.params.txHash };
    },
  );

  app.delete(
    "/cache",
    { preHandler: requireAdmin },
    async () => ({ invalidated: await clearAll() }),
  );

  app.get("/cache/stats", async () => {
    return getHitMissRatio();
  });
}
