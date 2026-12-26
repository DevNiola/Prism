import type { FastifyInstance } from "fastify";

/**
 * OpenAPI 3.1 document describing all v1 API routes.
 * Served at GET /v1/openapi.json — keep in sync with routes/*.ts.
 *
 * Path keys below are authored against the legacy /api prefixes for review
 * convenience and are rewritten to the stable /api/v1 surface at serve time;
 * the legacy alias is deprecated and emits Sunset/Deprecation headers.
 */
export const openapiDocument = {
  openapi: "3.1.0",
  info: {
    title: "Grat API",
    version: "0.1.0",
    description:
      "Machine-readable contract for the Grat Soroban transaction debugger server.",
  },
  servers: [{ url: "/", description: "Current host" }],
  paths: {
    "/health": {
      get: {
        operationId: "getHealth",
        summary: "Legacy combined health check (redirects to /health/ready)",
        tags: ["Health"],
        responses: {
          "302": {
            description: "Redirects to /health/ready",
          },
          "200": {
            description: "Server is healthy (after redirect)",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["status", "version"],
                  properties: {
                    status: { type: "string", enum: ["ok", "degraded"], example: "ok" },
                    version: { type: "string", minLength: 1, example: "0.1.0" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/health/live": {
      get: {
        operationId: "getHealthLive",
        summary: "Liveness probe",
        tags: ["Health"],
        responses: {
          "200": {
            description: "Process is alive",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["status"],
                  properties: {
                    status: { type: "string", enum: ["ok"], example: "ok" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/health/ready": {
      get: {
        operationId: "getHealthReady",
        summary: "Readiness probe checking Redis, Soroban RPC, and replay queue",
        tags: ["Health"],
        responses: {
          "200": {
            description: "All dependencies are healthy",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["status", "version", "dependencies"],
                  properties: {
                    status: { type: "string", enum: ["ok"], example: "ok" },
                    version: { type: "string", minLength: 1, example: "0.1.0" },
                    dependencies: {
                      type: "object",
                      required: ["redis", "soroban_rpc", "worker_queue"],
                      properties: {
                        redis: { type: "object" },
                        soroban_rpc: { type: "object" },
                        worker_queue: { type: "object" },
                      },
                    },
                  },
                },
              },
            },
          },
          "503": {
            description: "One or more dependencies are degraded",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["status", "version", "dependencies"],
                  properties: {
                    status: { type: "string", enum: ["degraded"], example: "degraded" },
                    version: { type: "string", minLength: 1, example: "0.1.0" },
                    dependencies: { type: "object" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/api/budget-thresholds": {
      get: {
        operationId: "getBudgetThresholds",
        summary: "Get CPU and memory budget warning thresholds",
        tags: ["Budget"],
        responses: {
          "200": {
            description: "Warning threshold percentages",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["cpu", "memory"],
                  properties: {
                    cpu: { type: "number", minimum: 1, maximum: 100, example: 80 },
                    memory: { type: "number", minimum: 1, maximum: 100, example: 80 },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/api/replay": {
      post: {
        operationId: "postReplay",
        summary: "Queue a replay job",
        tags: ["Replay"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["txHash"],
                properties: {
                  txHash: {
                    type: "string",
                    minLength: 64,
                    example:
                      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
                  },
                  network: {
                    type: "string",
                    enum: ["mainnet", "testnet", "futurenet", "standalone", "local"],
                    example: "testnet",
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Job queued",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["status"],
                  properties: {
                    status: { type: "string", enum: ["queued"], example: "queued" },
                  },
                },
              },
            },
          },
          "400": {
            description: "Invalid replay request payload",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["error"],
                  properties: {
                    error: {
                      type: "object",
                      required: ["code", "message"],
                      properties: {
                        code: { type: "string", example: "VALIDATION_ERROR" },
                        message: { type: "string", example: "Invalid replay request payload" },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/api/replay/{jobId}": {
      get: {
        operationId: "getReplayStatus",
        summary: "Get replay job status",
        tags: ["Replay"],
        parameters: [
          {
            name: "jobId",
            in: "path",
            required: true,
            schema: { type: "string", minLength: 1, example: "job-42" },
          },
        ],
        responses: {
          "200": {
            description: "Job status",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["jobId", "state", "progress", "result", "failedReason"],
                  properties: {
                    jobId: { type: "string", example: "job-42" },
                    state: { type: "string", example: "active" },
                    progress: {
                      oneOf: [{ type: "number" }, { type: "object" }, { type: "string" }],
                      example: 50,
                    },
                    result: {
                      oneOf: [{ type: "object" }, { type: "null" }],
                      example: null,
                    },
                    failedReason: {
                      oneOf: [{ type: "string" }, { type: "null" }],
                      example: null,
                    },
                  },
                },
              },
            },
          },
          "404": {
            description: "Replay job not found",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["error", "statusCode"],
                  properties: {
                    error: { type: "string", example: "Replay job 'job-42' not found" },
                    statusCode: { type: "number", example: 404 },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/api/session": {
      post: {
        operationId: "createSession",
        summary: "Create a debug session",
        tags: ["Session"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["txHash", "network", "wsUrl"],
                properties: {
                  txHash: {
                    type: "string",
                    minLength: 1,
                    example:
                      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
                  },
                  network: { type: "string", minLength: 1, example: "testnet" },
                  wsUrl: {
                    type: "string",
                    minLength: 1,
                    example: "ws://localhost:3002",
                  },
                },
              },
            },
          },
        },
        responses: {
          "201": {
            description: "Session created",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["sessionId", "token", "rawToken", "wsUrl", "createdAt"],
                  properties: {
                    sessionId: { type: "string", minLength: 1, example: "sess-123" },
                    token: { type: "string", minLength: 1, example: "eyJhbGciOiJIUzI1NiJ9.payload.sig" },
                    rawToken: { type: "string", minLength: 1, example: "tok-abc123" },
                    wsUrl: { type: "string", minLength: 1, example: "ws://localhost:3002" },
                    createdAt: {
                      type: "string",
                      format: "date-time",
                      example: "2026-01-01T00:00:00.000Z",
                    },
                  },
                },
              },
            },
          },
          "400": { description: "Missing or invalid fields" },
        },
      },
    },
    "/api/session/{sessionId}": {
      get: {
        operationId: "getSession",
        summary: "Get session metadata",
        tags: ["Session"],
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "sessionId",
            in: "path",
            required: true,
            schema: { type: "string", minLength: 1, example: "sess-123" },
          },
        ],
        responses: {
          "200": {
            description: "Session found",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["status", "session"],
                  properties: {
                    status: { type: "string", enum: ["active"], example: "active" },
                    session: { type: "object" },
                  },
                },
              },
            },
          },
          "401": { description: "Missing or invalid Authorization header" },
          "403": { description: "Session token does not grant access" },
          "404": { description: "Session not found" },
        },
      },
      delete: {
        operationId: "deleteSession",
        summary: "Close a debug session",
        tags: ["Session"],
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "sessionId",
            in: "path",
            required: true,
            schema: { type: "string", minLength: 1, example: "sess-123" },
          },
        ],
        responses: {
          "204": { description: "Session deleted" },
          "401": { description: "Missing Authorization header" },
          "403": { description: "Invalid or expired token" },
          "404": { description: "Session not found" },
        },
      },
    },
    "/api/session/{sessionId}/snapshot": {
      patch: {
        operationId: "updateSessionSnapshot",
        summary: "Push an updated trace snapshot",
        tags: ["Session"],
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "sessionId",
            in: "path",
            required: true,
            schema: { type: "string", minLength: 1, example: "sess-123" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["snapshot"],
                properties: {
                  snapshot: {
                    type: "object",
                    required: [
                      "ledger_sequence",
                      "nodes",
                      "state_diff",
                      "completed",
                    ],
                    properties: {
                      ledger_sequence: { type: "number", example: 51000 },
                      nodes: { type: "array", example: [] },
                      state_diff: { type: "array", example: [] },
                      completed: { type: "boolean", example: false },
                      resource_profile: {
                        oneOf: [{ type: "object" }, { type: "null" }],
                        example: null,
                      },
                      error: { type: "string", example: "HostError" },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Snapshot updated",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["status"],
                  properties: {
                    status: { type: "string", enum: ["ok"], example: "ok" },
                  },
                },
              },
            },
          },
          "400": { description: "Invalid snapshot payload" },
          "401": { description: "Missing Authorization header" },
          "403": { description: "Invalid or expired token" },
          "404": { description: "Session not found" },
        },
      },
    },
    "/api/session/{sessionId}/refresh": {
      post: {
        operationId: "refreshSession",
        summary: "Refresh session TTL on client activity",
        tags: ["Session"],
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "sessionId",
            in: "path",
            required: true,
            schema: { type: "string", minLength: 1, example: "sess-123" },
          },
        ],
        responses: {
          "200": {
            description: "Session refreshed",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["status", "refreshedAt"],
                  properties: {
                    status: { type: "string", enum: ["ok"], example: "ok" },
                    refreshedAt: {
                      type: "string",
                      format: "date-time",
                      example: "2026-01-01T00:00:00.000Z",
                    },
                  },
                },
              },
            },
          },
          "401": { description: "Missing Authorization header" },
          "403": { description: "Invalid or expired token" },
          "404": { description: "Session not found" },
        },
      },
    },
    "/api/session/{sessionId}/heartbeat": {
      post: {
        operationId: "sessionHeartbeat",
        summary: "Send a session heartbeat",
        tags: ["Session"],
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "sessionId",
            in: "path",
            required: true,
            schema: { type: "string", minLength: 1, example: "sess-123" },
          },
        ],
        responses: {
          "200": {
            description: "Heartbeat accepted",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["status", "updatedAt"],
                  properties: {
                    status: { type: "string", enum: ["ok"], example: "ok" },
                    updatedAt: {
                      type: "string",
                      format: "date-time",
                      example: "2026-01-01T00:00:00.000Z",
                    },
                  },
                },
              },
            },
          },
          "401": { description: "Missing Authorization header" },
          "403": { description: "Invalid or expired token" },
          "404": { description: "Session not found" },
        },
      },
    },
    "/api/ai/explain": {
      post: {
        operationId: "aiExplain",
        summary: "Get AI explanation for a diagnostic report",
        tags: ["AI"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["report", "tx_hash", "network"],
                properties: {
                  report: { type: "object", example: { error: "HostError" } },
                  tx_hash: { type: "string", minLength: 1, example: "abc123" },
                  network: { type: "string", minLength: 1, example: "testnet" },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "AI explanation returned",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    explanation: { type: "string", example: "Contract trapped on invalid input." },
                    suggestions: { type: "array", example: [] },
                  },
                },
              },
            },
          },
          "400": { description: "Missing required fields" },
          "413": { description: "AI input exceeds maximum length" },
          "429": { description: "Budget or concurrency limit exceeded" },
          "500": { description: "Internal server error" },
        },
      },
    },
    "/api/ai/explain/stream": {
      get: {
        operationId: "aiExplainStream",
        summary: "Stream AI explanation via Server-Sent Events",
        tags: ["AI"],
        parameters: [
          {
            name: "report",
            in: "query",
            required: true,
            schema: { type: "string", minLength: 1, example: "{\"error\":\"HostError\"}" },
          },
          {
            name: "tx_hash",
            in: "query",
            required: true,
            schema: { type: "string", minLength: 1, example: "abc123" },
          },
          {
            name: "network",
            in: "query",
            required: true,
            schema: { type: "string", minLength: 1, example: "testnet" },
          },
        ],
        responses: {
          "200": {
            description: "Server-Sent Event stream",
            content: {
              "text/event-stream": {
                schema: { type: "string", example: "data: [DONE]\n\n" },
              },
            },
          },
          "400": { description: "Missing required query params" },
          "413": { description: "AI input exceeds maximum length" },
        },
      },
    },
    "/api/ai/budget": {
      get: {
        operationId: "getAiBudget",
        summary: "Get current AI token budget status",
        tags: ["AI"],
        responses: {
          "200": {
            description: "Budget status",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: [
                    "allowed",
                    "hourly_remaining",
                    "daily_remaining",
                    "concurrent_active",
                  ],
                  properties: {
                    allowed: { type: "boolean", example: true },
                    hourly_remaining: { type: "number", example: 900 },
                    daily_remaining: { type: "number", example: 4500 },
                    concurrent_active: { type: "number", example: 0 },
                    concurrent_limit: { type: "number", example: 5 },
                    hourly_reset_at: {
                      type: "string",
                      format: "date-time",
                      example: "2026-01-01T01:00:00.000Z",
                    },
                    daily_reset_at: {
                      type: "string",
                      format: "date-time",
                      example: "2026-01-02T00:00:00.000Z",
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/api/ai/cache/{txHash}": {
      delete: {
        operationId: "invalidateAiCacheByTxHash",
        summary: "Invalidate cached AI responses for a transaction",
        tags: ["AI"],
        parameters: [
          {
            name: "txHash",
            in: "path",
            required: true,
            schema: { type: "string", minLength: 1, example: "abc123" },
          },
        ],
        responses: {
          "200": {
            description: "Invalidated count",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["invalidated", "tx_hash"],
                  properties: {
                    invalidated: { type: "number", example: 1 },
                    tx_hash: { type: "string", example: "abc123" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/api/ai/cache": {
      delete: {
        operationId: "clearAiCache",
        summary: "Clear the entire AI response cache",
        tags: ["AI"],
        responses: {
          "200": {
            description: "Total invalidated",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["invalidated"],
                  properties: { invalidated: { type: "number", example: 3 } },
                },
              },
            },
          },
        },
      },
    },
    "/api/cache/{key}": {
      delete: {
        operationId: "invalidateCacheKey",
        summary: "Manually invalidate a cache entry by key",
        tags: ["Cache"],
        parameters: [
          {
            name: "key",
            in: "path",
            required: true,
            schema: { type: "string", minLength: 1, example: "grat:cache:decode:v1:abc" },
          },
        ],
        responses: {
          "200": {
            description: "Invalidation outcome",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["status", "key", "success"],
                  properties: {
                    status: {
                      type: "string",
                      enum: ["invalidated", "not_found"],
                      example: "invalidated",
                    },
                    key: { type: "string", example: "grat:cache:decode:v1:abc" },
                    success: { type: "boolean", example: true },
                  },
                },
              },
            },
          },
          "400": { description: "Cache key is required" },
        },
      },
    },
    "/api/cache/stats": {
      get: {
        operationId: "getCacheStats",
        summary: "Get cache hit/miss ratio statistics",
        tags: ["Cache"],
        responses: {
          "200": {
            description: "Cache hit/miss statistics",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["ratio", "hits", "misses"],
                  properties: {
                    ratio: { type: "number", example: 0.75 },
                    hits: { type: "number", example: 3 },
                    misses: { type: "number", example: 1 },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/api/reports/render": {
      post: {
        operationId: "renderReportMarkdown",
        summary: "Render a stored diagnostic report as deterministic Markdown",
        tags: ["Reports"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                oneOf: [
                  { required: ["report"], not: { required: ["job_id"] } },
                  { required: ["job_id"], not: { required: ["report"] } },
                ],
                properties: {
                  report: { type: "object" },
                  job_id: { type: "string" },
                  tx_hash: { type: "string" },
                  network: { type: "string" },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Markdown document returned as an attachment",
            content: {
              "text/markdown": { schema: { type: "string" } },
            },
            headers: {
              "Content-Disposition": { schema: { type: "string" } },
              "X-Report-Template-Version": { schema: { type: "string" } },
              "X-Report-Checksum": { schema: { type: "string" } },
              "X-Report-SHA256": { schema: { type: "string" } },
            },
          },
          "400": { description: "Invalid report source" },
          "404": { description: "Replay job not found" },
          "409": { description: "Replay job is not complete or has no report" },
          "413": { description: "Report payload too large" },
        },
      },
    },
    "/api/reports/pdf": {
      post: {
        operationId: "queueReportPdf",
        summary: "Queue asynchronous headless PDF rendering for a report",
        tags: ["Reports"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                oneOf: [
                  { required: ["report"], not: { required: ["job_id"] } },
                  { required: ["job_id"], not: { required: ["report"] } },
                ],
                properties: {
                  report: { type: "object" },
                  job_id: { type: "string" },
                  tx_hash: { type: "string" },
                  network: { type: "string" },
                },
              },
            },
          },
        },
        responses: {
          "202": {
            description: "Rendering job accepted",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    jobId: { type: "string" },
                    status: { type: "string", example: "queued" },
                    poll: { type: "string" },
                    download: { type: "string" },
                  },
                },
              },
            },
          },
          "400": { description: "Invalid report source" },
          "404": { description: "Replay job not found" },
          "409": { description: "Replay job is not complete or has no report" },
          "413": { description: "Report payload too large" },
        },
      },
    },
    "/api/reports/jobs/{jobId}": {
      get: {
        operationId: "getReportJob",
        summary: "Poll report rendering job lifecycle",
        tags: ["Reports"],
        parameters: [
          {
            name: "jobId",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": {
            description:
              "Job status (queued | running | done | failed) with optional result",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    jobId: { type: "string" },
                    status: { type: "string", example: "done" },
                    progress: { type: "number" },
                    result: { type: "object" },
                    failed_reason: { type: "string", nullable: true },
                  },
                },
              },
            },
          },
          "404": { description: "Report job not found" },
        },
      },
    },
    "/api/reports/jobs/{jobId}/pdf": {
      get: {
        operationId: "downloadReportPdf",
        summary: "Download the completed report PDF",
        tags: ["Reports"],
        parameters: [
          {
            name: "jobId",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": {
            description: "PDF attachment",
            content: {
              "application/pdf": {
                schema: { type: "string", format: "binary" },
              },
            },
          },
          "404": { description: "Report job not found" },
          "409": { description: "Report job is not complete or failed" },
          "503": { description: "PDF renderer is not configured" },
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
      },
    },
  },
} as const;

export async function openapiRoute(app: FastifyInstance) {
  app.get("/v1/openapi.json", async (_request, reply) => {
    return reply
      .header("Content-Type", "application/json")
      .send(versionedOpenApiDocument);
  });
}

/**
 * Rewrite the authored `/api/...` path keys onto the stable `/api/v1/...`
 * surface so the published contract always describes the versioned routes.
 */
const versionedOpenApiDocument = {
  ...openapiDocument,
  info: {
    ...openapiDocument.info,
    description:
      "Machine-readable contract for the Grat Soroban transaction debugger server. " +
      "The stable surface is /api/v1; unversioned /api paths are a deprecated alias served during the dual-run window.",
  },
  paths: Object.fromEntries(
    Object.entries(openapiDocument.paths).map(([path, definition]) => [
      path.replace(/^\/api\//, "/api/v1/"),
      definition,
    ]),
  ),
};
