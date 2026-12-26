import type { FastifyInstance } from "fastify";
import type {
  BudgetNotification,
  BudgetThresholds,
  SessionStore,
  TraceSnapshot,
} from "../session-store";
import { checkReplayBudget } from "../budget";
import { defaultRateLimiter } from "../middleware/rate-limiter";
import { broadcastTraceMessage } from "../ws/trace-stream";

// ---------------------------------------------------------------------------
// Request / response schemas
// ---------------------------------------------------------------------------

const createSessionSchema = {
  body: {
    type: "object",
    required: ["txHash", "network", "wsUrl"],
    properties: {
      txHash: { type: "string", minLength: 1 },
      network: { type: "string", minLength: 1 },
      wsUrl: { type: "string", minLength: 1 },
      budgetThresholds: { type: "object" },
    },
  },
} as const;

function validateThresholds(value: unknown): BudgetThresholds | null | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object") return null;
  const thresholds = value as Record<string, unknown>;
  const approachingLimit = thresholds.approachingLimit;
  if (typeof approachingLimit !== "number" || !Number.isFinite(approachingLimit) || approachingLimit <= 0 || approachingLimit > 1) return null;
  const resourceLimits = thresholds.resourceLimits;
  if (!resourceLimits || typeof resourceLimits !== "object") return null;
  for (const [name, limit] of Object.entries(resourceLimits as Record<string, unknown>)) {
    if (!["cpu", "memory", "readBytes", "writeBytes"].includes(name) || typeof limit !== "number" || !Number.isFinite(limit) || limit < 0) return null;
  }
  return thresholds as unknown as BudgetThresholds;
}

const sessionIdParamSchema = {
  params: {
    type: "object",
    required: ["sessionId"],
    properties: {
      sessionId: { type: "string", minLength: 1 },
    },
  },
} as const;

const updateSnapshotSchema = {
  params: {
    type: "object",
    required: ["sessionId"],
    properties: {
      sessionId: { type: "string", minLength: 1 },
    },
  },
  body: {
    type: "object",
    required: ["snapshot"],
    properties: {
      snapshot: {
        type: "object",
        required: ["ledger_sequence", "nodes", "state_diff", "completed"],
        properties: {
          ledger_sequence: { type: "number" },
          nodes: { type: "array" },
          resource_profile: { type: ["object", "null"] },
          state_diff: { type: "array" },
          completed: { type: "boolean" },
          error: { type: "string" },
        },
      },
    },
  },
} as const;

// ---------------------------------------------------------------------------
// Helper – pull the SessionStore off the Fastify instance decorator
// ---------------------------------------------------------------------------
function getStore(app: FastifyInstance): SessionStore {
  // The store is registered as a decorator in index.ts under the key
  // `sessionStore`.  Cast via `any` to keep the route file free of
  // declaration-merging boilerplate.
  return (app as any).sessionStore as SessionStore;
}

// ---------------------------------------------------------------------------
// Helper – extract and validate a Bearer token from the Authorization header
// ---------------------------------------------------------------------------
function extractBearer(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1] : null;
}

// ---------------------------------------------------------------------------
// Route plugin
// ---------------------------------------------------------------------------

export async function sessionRoutes(app: FastifyInstance) {
  const store = getStore(app);

  // ------------------------------------------------------------------
  // GET /api/sessions
  // List stored sessions with opaque cursor pagination and filters.
  // Clients should treat the cursor as an opaque token.
  //
  // Query parameters (all optional):
  //   cursor        – opaque page token from the previous response
  //   limit         – page size (1–100, default 20)
  //   network       – filter by Stellar network
  //   errorCode     – substring match on the snapshot error field
  //   errorSeverity – "none"|"warning"|"error"|"fatal"
  //   from          – ISO-8601 lower bound on createdAt
  //   to            – ISO-8601 upper bound on createdAt
  // ------------------------------------------------------------------
  app.get<{ Querystring: SessionHistoryQuery }>(
    "/sessions",
    {
      schema: { querystring: sessionHistoryQuerySchema },
      preHandler: [defaultRateLimiter],
    },
    async (request, reply) => {
      const q = request.query;

      // Validate cursor format up front to give a clean 400.
      if (q.cursor) {
        const decoded = decodeCursor(q.cursor);
        if (!decoded) {
          return reply.status(400).send({
            statusCode: 400,
            error: "Bad Request",
            message: "Invalid 'cursor': value is malformed or was not issued by this server.",
          });
        }
      }

      // Validate date range.
      let fromDate: Date | null = null;
      let toDate: Date | null = null;
      try {
        fromDate = parseDateTime(q.from, "from");
        toDate = parseDateTime(q.to, "to");
        validateDateRange(fromDate, toDate);
      } catch (err: unknown) {
        return reply.status(400).send({
          statusCode: 400,
          error: "Bad Request",
          message: err instanceof Error ? err.message : "Invalid date range",
        });
      }

      const page = await store.list({
        cursor: q.cursor,
        limit: q.limit,
        network: q.network,
        errorCode: q.errorCode,
        errorSeverity: q.errorSeverity,
        from: fromDate?.toISOString(),
        to: toDate?.toISOString(),
      });

      return reply.send(page);
    },
  );

  // ------------------------------------------------------------------
  // POST /api/session
  // CLI registers a new debug session and receives back a sessionId +
  // secret token that it must include on subsequent authenticated calls.
  // ------------------------------------------------------------------
  app.post<{
    Body: { txHash: string; network: string; wsUrl: string; budgetThresholds?: BudgetThresholds };
  }>("/session", { schema: createSessionSchema, preHandler: [defaultRateLimiter] }, async (request, reply) => {
    const { txHash, network, wsUrl, budgetThresholds } = request.body;
    const thresholds = validateThresholds(budgetThresholds);
    if (thresholds === null) return reply.status(400).send({ error: "Invalid budgetThresholds" });

    const meta = await store.create({ txHash, network, wsUrl, budgetThresholds: thresholds });
    const jwtToken = signSessionToken({
      sessionId: meta.sessionId,
      txHash,
      network,
    });

    // Return the full meta and signed JWT to the client.
    return reply.status(201).send({
      sessionId: meta.sessionId,
      token: jwtToken,
      rawToken: meta.token,
      wsUrl: meta.wsUrl,
      createdAt: meta.createdAt,
    });
  });

  // ------------------------------------------------------------------
  // GET /api/session/:sessionId
  // Frontend polls / bootstraps from this endpoint.
  // Protected with JWT authentication.
  // ------------------------------------------------------------------
  app.get<{
    Params: { sessionId: string };
  }>(
    "/session/:sessionId",
    {
      schema: sessionIdParamSchema,
      preHandler: [sessionAuthMiddleware as any],
    },
    async (request, reply) => {
      const { sessionId } = request.params;

      const meta = await store.get(sessionId);

      if (!meta) {
        return reply.status(404).send({
          status: "not_found",
          message: `Session '${sessionId}' does not exist or has expired.`,
        });
      }

      // Strip the secret token before sending to the frontend.
      const { token: _omit, ...publicMeta } = meta;

      return reply.send({
        status: "active",
        session: publicMeta,
      });
    },
  );

  // ------------------------------------------------------------------
  // PATCH /api/session/:sessionId/snapshot
  // CLI pushes an updated trace snapshot (e.g. after each streamed
  // batch of nodes) so the frontend can bootstrap from a mid-stream
  // state when it joins late or reconnects.
  // Requires: Authorization: Bearer <token>
  // ------------------------------------------------------------------
  app.patch<{
    Params: { sessionId: string };
    Body: { snapshot: TraceSnapshot };
  }>(
    "/session/:sessionId/snapshot",
    { schema: updateSnapshotSchema },
    async (request, reply) => {
      const { sessionId } = request.params;
      const { snapshot } = request.body;

      const token = extractBearer(request.headers.authorization);
      if (!token) {
        return reply
          .status(401)
          .send({ error: "Missing Authorization header" });
      }

      const valid = await store.verifyToken(sessionId, token);
      if (!valid) {
        return reply.status(403).send({ error: "Invalid or expired token" });
      }

      const sessionMeta = await store.get(sessionId);
      const previousUsage = sessionMeta?.traceSnapshot?.resource_profile;
      const updated = await store.updateSnapshot(sessionId, snapshot);
      if (!updated) {
        return reply.status(404).send({
          status: "not_found",
          message: `Session '${sessionId}' does not exist or has expired.`,
        });
      }

      if (snapshot.resource_profile) {
        await checkReplayBudget(
          sessionMeta?.txHash ?? "unknown",
          snapshot.resource_profile,
          previousUsage,
        );
        const profile = snapshot.resource_profile as Record<string, number | undefined>;
        const checks = [
          ["cpu", profile.cpu_used, profile.cpu_limit],
          ["memory", profile.memory_used, profile.memory_limit],
          ["read_bytes", profile.read_bytes, profile.read_limit],
          ["write_bytes", profile.write_bytes, profile.write_limit],
        ] as const;
        for (const [resourceClass, used, limit] of checks) {
          if (typeof used !== "number" || typeof limit !== "number" || limit <= 0) continue;
          if (used < limit * (sessionMeta?.budgetThresholds.approachingLimit ?? 0.8)) continue;
          const notification: BudgetNotification = {
            type: "budget_alert",
            alert: used >= limit ? "exceeded" : "approaching_limit",
            resource_class: resourceClass,
            severity: used >= limit ? "critical" : "warning",
            used,
            limit,
            session_id: sessionId,
            tx_hash: sessionMeta?.txHash,
            created_at: new Date().toISOString(),
          };
          await store.addNotification(sessionId, notification);
          broadcastTraceMessage(notification);
        }
      }

      return reply.send({ status: "ok" });
    },
  );

  app.get<{ Params: { sessionId: string } }>(
    "/session/:sessionId/notifications",
    { schema: sessionIdParamSchema, preHandler: [sessionAuthMiddleware as any] },
    async (request, reply) => {
      const meta = await store.get(request.params.sessionId);
      if (!meta) {
        return reply.status(404).send({ status: "not_found" });
      }
      return reply.send({
        notifications: await store.getNotifications(request.params.sessionId),
      });
    },
  );

  // ------------------------------------------------------------------
  // POST /api/session/:sessionId/refresh
  // Refresh the session TTL on any client activity (e.g. frontend tab
  // becomes visible, user interacts with the UI).
  // Requires: Authorization: Bearer <token>
  // ------------------------------------------------------------------
  app.post<{
    Params: { sessionId: string };
  }>(
    "/session/:sessionId/refresh",
    { schema: sessionIdParamSchema },
    async (request, reply) => {
      const { sessionId } = request.params;

      const token = extractBearer(request.headers.authorization);
      if (!token) {
        return reply
          .status(401)
          .send({ error: "Missing Authorization header" });
      }

      const valid = await store.verifyToken(sessionId, token);
      if (!valid) {
        return reply.status(403).send({ error: "Invalid or expired token" });
      }

      const touched = await store.touch(sessionId);
      if (!touched) {
        return reply.status(404).send({
          status: "not_found",
          message: `Session '${sessionId}' does not exist or has expired.`,
        });
      }

      return reply.send({ status: "ok", refreshedAt: new Date().toISOString() });
    },
  );

  // ------------------------------------------------------------------
  // POST /api/session/:sessionId/heartbeat
  // CLI sends periodic pings to prevent session expiry while a long-
  // running trace is still in progress.
  // Requires: Authorization: Bearer <token>
  // ------------------------------------------------------------------
  app.post<{
    Params: { sessionId: string };
  }>(
    "/session/:sessionId/heartbeat",
    { schema: sessionIdParamSchema },
    async (request, reply) => {
      const { sessionId } = request.params;

      const token = extractBearer(request.headers.authorization);
      if (!token) {
        return reply
          .status(401)
          .send({ error: "Missing Authorization header" });
      }

      const valid = await store.verifyToken(sessionId, token);
      if (!valid) {
        return reply.status(403).send({ error: "Invalid or expired token" });
      }

      const touched = await store.touch(sessionId);
      if (!touched) {
        return reply.status(404).send({
          status: "not_found",
          message: `Session '${sessionId}' does not exist or has expired.`,
        });
      }

      return reply.send({ status: "ok", updatedAt: new Date().toISOString() });
    },
  );

  // ------------------------------------------------------------------
  // DELETE /api/session/:sessionId
  // CLI explicitly closes the session (e.g. user presses Ctrl-C).
  // Requires: Authorization: Bearer <token>
  // ------------------------------------------------------------------
  app.delete<{
    Params: { sessionId: string };
  }>(
    "/session/:sessionId",
    { schema: sessionIdParamSchema },
    async (request, reply) => {
      const { sessionId } = request.params;

      const token = extractBearer(request.headers.authorization);
      if (!token) {
        return reply
          .status(401)
          .send({ error: "Missing Authorization header" });
      }

      const valid = await store.verifyToken(sessionId, token);
      if (!valid) {
        return reply.status(403).send({ error: "Invalid or expired token" });
      }

      const deleted = await store.delete(sessionId);
      if (!deleted) {
        return reply.status(404).send({
          status: "not_found",
          message: `Session '${sessionId}' does not exist or has expired.`,
        });
      }

      return reply.status(204).send();
    },
  );
}
