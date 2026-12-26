/**
 * Trace ID middleware for issue #674.
 *
 * Generates or accepts a trace ID on every incoming request and propagates it:
 *   - Through Fastify's request object (request.traceId)
 *   - Into every log line emitted via request.log (via child logger bindings)
 *   - Into error responses as { trace_id }
 *   - Back to the caller in the X-Trace-ID response header
 *
 * Workers and queue jobs receive the trace_id in their job payload so that
 * log lines from the worker correlate with the originating HTTP request.
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";

/** Header name used to accept / return trace IDs. */
export const TRACE_ID_HEADER = "x-trace-id";

/**
 * Augment FastifyRequest with our custom traceId property.
 * Declaration merging lives in this file so callers just import the type.
 */
declare module "fastify" {
  interface FastifyRequest {
    traceId: string;
  }
}

/**
 * Register the trace-context lifecycle hooks on a Fastify instance:
 *
 * 1. onRequest  – attach traceId to the request (from header or generated).
 * 2. onSend     – echo X-Trace-ID on every response.
 * 3. setErrorHandler – inject trace_id into error response bodies.
 */
export function registerTraceContext(server: FastifyInstance): void {
  // 1. Attach trace ID to each request and re-bind the logger so every log
  //    line emitted via request.log automatically carries the trace_id.
  server.addHook("onRequest", async (request: FastifyRequest) => {
    const incoming = request.headers[TRACE_ID_HEADER];
    request.traceId =
      typeof incoming === "string" && incoming.trim()
        ? incoming.trim()
        : randomUUID();

    // Rebind the logger so all subsequent request.log calls include trace_id.
    // Fastify exposes a pino child-logger; we shadow it with a child binding.
    (request as any).log = request.log.child({
      trace_id: request.traceId,
      route: request.url,
    });
  });

  // 2. Echo trace ID as a response header on every reply.
  server.addHook("onSend", async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.traceId) {
      reply.header(TRACE_ID_HEADER, request.traceId);
    }
  });

  // 3. Inject trace_id into unhandled error responses.
  server.setErrorHandler(async (error, request: FastifyRequest, reply: FastifyReply) => {
    const statusCode = error.statusCode ?? 500;
    request.log.error(
      { err: error, trace_id: request.traceId },
      error.message || "Unhandled error",
    );
    return reply.status(statusCode).send({
      statusCode,
      error: error.name || "Error",
      message: error.message,
      trace_id: request.traceId,
    });
  });
}

/**
 * Convenience helper: given a traceId, return the extra fields that should be
 * added to a BullMQ job payload so the worker can include them in its log lines.
 */
export function traceJobPayload(traceId: string): { trace_id: string } {
  return { trace_id: traceId };
}
