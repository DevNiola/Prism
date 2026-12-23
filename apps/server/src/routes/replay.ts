import type { FastifyInstance, FastifyRequest } from "fastify";
import { replayRateLimiter } from "../middleware/rate-limiter";
import { replayQueue } from "../workers/queue";

export async function replayRoutes(app: FastifyInstance) {
  app.post("/replay", { preHandler: [replayRateLimiter] }, async (request: FastifyRequest, reply) => {
    const traceId = (request as any).traceId as string | undefined;

    const jobData: Record<string, unknown> = {
      ...(request.body as Record<string, unknown> ?? {}),
      requestId: request.id,
      // Propagate the HTTP-layer trace ID into the job payload so the
      // worker can include it in every log line it emits.
      ...(traceId ? { trace_id: traceId } : {}),
    };

    return { status: "queued", trace_id: traceId };
  });

  app.get("/replay/:jobId", async (request, reply) => {
    const { jobId } = request.params as { jobId: string };
    const traceId = (request as any).traceId as string | undefined;

    const job = await replayQueue.getJob(jobId);

    if (!job) {
      return reply.status(404).send({
        error: `Replay job '${jobId}' not found`,
        statusCode: 404,
        trace_id: traceId,
      });
    }

    const state = await job.getState();
    const progress = job.progress;

    return {
      jobId: job.id,
      state,
      progress,
      result: job.returnvalue || null,
      failedReason: job.failedReason || null,
      trace_id: traceId,
    };
  });
}
