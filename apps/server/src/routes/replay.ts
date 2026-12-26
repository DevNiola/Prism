import type { FastifyInstance, FastifyRequest } from "fastify";
import { replayRateLimiter } from "../middleware/rate-limiter";
import { replayIdempotencyMiddleware } from "../middleware/idempotency";
import { errorEnvelope } from "../middleware/error-handler";
import { replayPostBodySchema } from "../validators/schemas";
import { replayQueue } from "../workers/queue";
import { abortIdempotency, completeIdempotency } from "../dedup";

export interface ReplaySubmissionResponse {
  status: "queued";
  jobId: string;
  txHash: string;
  network: string;
}

export async function replayRoutes(app: FastifyInstance) {
  app.post(
    "/replay",
    { preHandler: [replayRateLimiter, replayIdempotencyMiddleware] },
    async (request, reply) => {
      const parsed = replayPostBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send(
          errorEnvelope(
            "VALIDATION_ERROR",
            "Invalid replay request payload",
            parsed.error.errors,
          ),
        );
      }

      const txHash = parsed.data.txHash.toLowerCase();
      const network = parsed.data.network.toLowerCase();
      const idempotencyCtx = request.idempotencyContext;

      try {
        const job = await replayQueue.add("replay", {
          txHash,
          network,
          requestId: request.id,
          ...(idempotencyCtx ? { idempotencyKey: idempotencyCtx.key } : {}),
        });

        const jobId = String(job?.id ?? request.id);
        const responseBody: ReplaySubmissionResponse = {
          status: "queued",
          jobId,
          txHash,
          network,
        };

        if (idempotencyCtx) {
          await completeIdempotency(idempotencyCtx.scopedKey, {
            key: idempotencyCtx.key,
            network: idempotencyCtx.network,
            txHash: idempotencyCtx.txHash,
            jobId,
            statusCode: 200,
            result: responseBody,
            createdAt: idempotencyCtx.createdAt,
            ttlSec: idempotencyCtx.ttlSec,
          });
          reply.header("Idempotency-Key", idempotencyCtx.key);
          reply.header("Idempotency-Replayed", "false");
        }

        return reply.status(200).send(responseBody);
      } catch (err) {
        if (idempotencyCtx) {
          await abortIdempotency(idempotencyCtx.scopedKey);
        }
        throw err;
      }
    },
  );

  app.get("/replay/:jobId", { preHandler: [replayRateLimiter] }, async (request, reply) => {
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
