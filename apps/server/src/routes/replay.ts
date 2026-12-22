import type { FastifyInstance } from "fastify";
import { replayRateLimiter } from "../middleware/rate-limiter";
import { errorEnvelope } from "../middleware/error-handler";
import { replayPostBodySchema } from "../validators/schemas";
import { replayQueue } from "../workers/queue";
import { sorobanRpc } from "../rpc/client";

export async function replayRoutes(app: FastifyInstance) {
  app.post("/replay", { preHandler: [replayRateLimiter] }, async (request, reply) => {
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

    // parsed.data contains the validated and defaulted fields
    const { txHash, network } = parsed.data;

    // Best-effort decode fetch through the RPC circuit breaker: an open
    // breaker serves the cached decode (flagged stale) instead of stalling
    // the queue admission path, and hard failures never block queueing.
    let decode: {
      data: unknown;
      stale: boolean;
      served_from: string;
    } | null = null;
    try {
      const decoded = await sorobanRpc.getTransaction(txHash, network);
      decode = {
        data: decoded.data,
        stale: decoded.stale,
        served_from: decoded.served_from,
      };
    } catch (err) {
      request.log.warn(
        {
          tx_hash: txHash,
          error: String(err),
          breaker_state: sorobanRpc.snapshot().state,
        },
        "RPC decode unavailable during replay admission",
      );
    }

    return { status: "queued", decode };
  });

  app.get("/replay/:jobId", { preHandler: [replayRateLimiter] }, async (request, reply) => {
    const { jobId } = request.params as { jobId: string };
    const job = await replayQueue.getJob(jobId);

    if (!job) {
      return reply.status(404).send({
        error: `Replay job '${jobId}' not found`,
        statusCode: 404,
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
    };
  });
}
