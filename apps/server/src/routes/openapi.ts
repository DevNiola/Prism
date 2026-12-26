import type { FastifyInstance } from "fastify";

/**
 * OpenAPI 3.1 document describing all v1 API routes.
 * Served at GET /v1/openapi.json — keep in sync with routes/*.ts.
 *
 * Path keys below are authored against the legacy /api prefixes for review
 * convenience and are rewritten to the stable /api/v1 surface at serve time;
 * the legacy alias is deprecated and emits Sunset/Deprecation headers.
 */
const openapiDocument = {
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
        summary: "Health check",
        tags: ["Health"],
        responses: {
          "200": {
            description: "Server is healthy",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    status: { type: "string", example: "ok" },
                    version: { type: "string", example: "0.1.0" },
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
        responses: {
          "200": {
            description: "Job queued",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    status: { type: "string", example: "queued" },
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
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": {
            description: "Job status",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    status: { type: "string", example: "pending" },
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
                  txHash: { type: "string", minLength: 1 },
                  network: { type: "string", minLength: 1 },
                  wsUrl: { type: "string", minLength: 1 },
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
                  properties: {
                    sessionId: { type: "string" },
                    token: { type: "string" },
                    wsUrl: { type: "string" },
                    createdAt: { type: "string", format: "date-time" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/api/session/{sessionId}": {
      get: {
        operationId: "getSession",
        summary: "Get session metadata",
        tags: ["Session"],
        parameters: [
          {
            name: "sessionId",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": {
            description: "Session found",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    status: { type: "string", example: "active" },
                    session: { type: "object" },
                  },
                },
              },
            },
          },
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
            schema: { type: "string" },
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
            schema: { type: "string" },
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
                      ledger_sequence: { type: "number" },
                      nodes: { type: "array" },
                      state_diff: { type: "array" },
                      completed: { type: "boolean" },
                      resource_profile: {
                        oneOf: [{ type: "object" }, { type: "null" }],
                      },
                      error: { type: "string" },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Snapshot updated" },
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
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": {
            description: "Heartbeat accepted",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    status: { type: "string" },
                    updatedAt: { type: "string", format: "date-time" },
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
                  report: { type: "object" },
                  tx_hash: { type: "string" },
                  network: { type: "string" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "AI explanation returned" },
          "400": { description: "Missing required fields" },
          "429": { description: "Budget or concurrency limit exceeded" },
          "500": { description: "Internal server error" },
        },
      },
    },
    "/api/ai/budget": {
      get: {
        operationId: "getAiBudget",
        summary: "Get current AI token budget status",
        tags: ["AI"],
        responses: {
          "200": { description: "Budget status" },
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
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": {
            description: "Invalidated count",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    invalidated: { type: "number" },
                    tx_hash: { type: "string" },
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
                  properties: { invalidated: { type: "number" } },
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
