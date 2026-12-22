import type { FastifyInstance } from "fastify";
import { MAX_BODY_BYTES } from "../validators/schemas";

/**
 * Register a content-length / body-size guard on the Fastify instance.
 * Rejects requests with a payload larger than MAX_BODY_BYTES with 413.
 */
export function registerBodyLimit(app: FastifyInstance): void {
  app.addHook("preHandler", async (request, reply) => {
    const contentLength = Number(request.headers["content-length"]);
    if (!Number.isNaN(contentLength) && contentLength > MAX_BODY_BYTES) {
      await reply.status(413).send({
        error: "Payload Too Large",
        message: `Request body must not exceed ${MAX_BODY_BYTES} bytes (${MAX_BODY_BYTES / 1024} KiB).`,
        limit_bytes: MAX_BODY_BYTES,
      });
    }
  });
}
