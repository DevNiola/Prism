import type { FastifyReply, FastifyRequest } from "fastify";
import {
  beginIdempotency,
  validateIdempotencyKey,
} from "../dedup/idempotency";
import { replayPostBodySchema } from "../validators/schemas";
import { errorEnvelope } from "./error-handler";

export interface IdempotencyRequestContext {
  key: string;
  scopedKey: string;
  network: string;
  txHash: string;
  requestId: string;
  createdAt: string;
  ttlSec?: number;
}

export interface IdempotencyMiddlewareOptions {
  /** Override TTL (seconds) for stored completed results. */
  ttlSec?: number;
  /** Override TTL (ms) for in-flight locks. */
  inFlightLockTtlMs?: number;
  /** When true, rejects requests missing the Idempotency-Key header with 400. */
  requireKey?: boolean;
}

declare module "fastify" {
  interface FastifyRequest {
    idempotencyContext?: IdempotencyRequestContext;
  }
}

/**
 * Creates a Fastify preHandler middleware that validates the `Idempotency-Key`
 * header on replay submissions, short-circuits duplicate completed requests
 * with their stored result, and returns `202 Accepted` for in-flight conflicts.
 */
export function createIdempotencyMiddleware(
  options: IdempotencyMiddlewareOptions = {},
) {
  const { ttlSec, inFlightLockTtlMs, requireKey = false } = options;

  return async function idempotencyMiddleware(
    request: FastifyRequest,
    reply: FastifyReply,
  ) {
    const rawHeader = request.headers["idempotency-key"];
    const validation = validateIdempotencyKey(rawHeader);

    if (!validation.valid) {
      return reply
        .status(400)
        .send(errorEnvelope("INVALID_IDEMPOTENCY_KEY", validation.error));
    }

    if (validation.key === null) {
      if (requireKey) {
        return reply
          .status(400)
          .send(
            errorEnvelope(
              "INVALID_IDEMPOTENCY_KEY",
              "Missing required Idempotency-Key header",
            ),
          );
      }
      return;
    }

    // Validate body fields needed for key scoping (network + txHash).
    // If payload validation fails, defer to the route handler's standard 400
    // VALIDATION_ERROR response without acquiring an idempotency lock.
    const parsedBody = replayPostBodySchema.safeParse(request.body);
    if (!parsedBody.success) {
      return;
    }

    const key = validation.key;
    const txHash = parsedBody.data.txHash.toLowerCase();
    const network = parsedBody.data.network.toLowerCase();

    const result = await beginIdempotency({
      key,
      network,
      txHash,
      requestId: request.id,
      inFlightLockTtlMs,
    });

    if (result.outcome === "replayed") {
      reply.header("Idempotency-Key", key);
      reply.header("Idempotency-Replayed", "true");
      return reply
        .status(result.record.statusCode ?? 200)
        .send(result.record.result);
    }

    if (result.outcome === "in_flight") {
      reply.header("Idempotency-Key", key);
      reply.header("Idempotency-Status", "in_flight");
      return reply.status(202).send({
        status: "accepted",
        idempotencyStatus: "in_flight",
        jobId: result.record?.jobId ?? null,
        txHash,
        network,
        message:
          "A replay submission with this Idempotency-Key is already in flight.",
      });
    }

    request.idempotencyContext = {
      key,
      scopedKey: result.scopedKey,
      network,
      txHash,
      requestId: result.requestId,
      createdAt: result.record.createdAt,
      ttlSec,
    };
  };
}

export const replayIdempotencyMiddleware = createIdempotencyMiddleware();
