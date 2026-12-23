/**
 * OpenAPI 3.1 document fragment describing the Prism server's public API.
 *
 * This file is the single source of truth for API documentation.  It is
 * served verbatim by GET /openapi.json and is used by CI to lint the spec.
 */

export const openApiDocument = {
  openapi: "3.1.0",
  info: {
    title: "Prism Server API",
    version: "0.1.0",
    description:
      "HTTP + WebSocket API for Prism – Soroban transaction debugging and replay.",
  },
  servers: [{ url: "/api", description: "Prism API prefix" }],

  paths: {
    // -----------------------------------------------------------------------
    // Session history list  (issue #675 – cursor pagination + filters)
    // -----------------------------------------------------------------------
    "/sessions": {
      get: {
        operationId: "listSessions",
        summary: "List stored debug sessions",
        description:
          "Returns a cursor-paginated list of debug sessions in reverse-chronological order " +
          "(newest first). The cursor is opaque and stable under concurrent inserts.",
        tags: ["sessions"],
        parameters: [
          {
            name: "cursor",
            in: "query",
            required: false,
            description:
              "Opaque page token returned by the previous response in `nextCursor`. " +
              "Omit to start from the most recent session.",
            schema: { type: "string" },
          },
          {
            name: "limit",
            in: "query",
            required: false,
            description: "Number of sessions per page (1–100). Defaults to 20.",
            schema: { type: "integer", minimum: 1, maximum: 100, default: 20 },
          },
          {
            name: "network",
            in: "query",
            required: false,
            description: "Filter sessions by Stellar network.",
            schema: {
              type: "string",
              enum: ["mainnet", "testnet", "futurenet", "standalone", "local"],
            },
          },
          {
            name: "errorCode",
            in: "query",
            required: false,
            description:
              "Case-insensitive substring match against the session's snapshot error field.",
            schema: { type: "string", maxLength: 64 },
          },
          {
            name: "errorSeverity",
            in: "query",
            required: false,
            description:
              "Return only sessions whose snapshot has an error at the given severity or above. " +
              "Use `none` to return all sessions regardless of error state.",
            schema: {
              type: "string",
              enum: ["none", "warning", "error", "fatal"],
            },
          },
          {
            name: "from",
            in: "query",
            required: false,
            description: "ISO-8601 lower bound (inclusive) on `createdAt`.",
            schema: { type: "string", format: "date-time" },
          },
          {
            name: "to",
            in: "query",
            required: false,
            description: "ISO-8601 upper bound (inclusive) on `createdAt`.",
            schema: { type: "string", format: "date-time" },
          },
        ],
        responses: {
          "200": {
            description: "A page of session summaries.",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["sessions", "nextCursor", "total"],
                  properties: {
                    sessions: {
                      type: "array",
                      items: { $ref: "#/components/schemas/SessionSummary" },
                    },
                    nextCursor: {
                      type: ["string", "null"],
                      description:
                        "Pass this value as `cursor` in the next request to fetch the following page. " +
                        "Null when there are no more results.",
                    },
                    total: {
                      type: "integer",
                      description: "Total number of sessions in the index (unfilitered).",
                    },
                  },
                },
              },
            },
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "429": { $ref: "#/components/responses/RateLimited" },
        },
      },
    },

    // -----------------------------------------------------------------------
    // Single session
    // -----------------------------------------------------------------------
    "/session": {
      post: {
        operationId: "createSession",
        summary: "Register a new debug session",
        tags: ["sessions"],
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
            description: "Session created.",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CreateSessionResponse" },
              },
            },
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "429": { $ref: "#/components/responses/RateLimited" },
        },
      },
    },

    "/session/{sessionId}": {
      get: {
        operationId: "getSession",
        summary: "Get a session by ID",
        tags: ["sessions"],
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
            description: "Session found.",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    status: { type: "string", example: "active" },
                    session: { $ref: "#/components/schemas/SessionSummary" },
                  },
                },
              },
            },
          },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
      delete: {
        operationId: "deleteSession",
        summary: "Close a session",
        tags: ["sessions"],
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
          "204": { description: "Session deleted." },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
    },

    "/session/{sessionId}/snapshot": {
      patch: {
        operationId: "updateSnapshot",
        summary: "Push an updated trace snapshot",
        tags: ["sessions"],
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
                  snapshot: { $ref: "#/components/schemas/TraceSnapshot" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Snapshot updated." },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
    },

    "/session/{sessionId}/heartbeat": {
      post: {
        operationId: "sessionHeartbeat",
        summary: "Extend a session's TTL",
        tags: ["sessions"],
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
          "200": { description: "TTL refreshed." },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
    },

    // -----------------------------------------------------------------------
    // Health
    // -----------------------------------------------------------------------
    "/health": {
      get: {
        operationId: "getHealth",
        summary: "Service health check",
        tags: ["system"],
        responses: {
          "200": { description: "All dependencies healthy." },
          "503": { description: "One or more dependencies are degraded." },
        },
      },
    },
  },

  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description: "Session JWT issued by POST /api/session.",
      },
    },

    schemas: {
      SessionSummary: {
        type: "object",
        required: ["sessionId", "txHash", "network", "wsUrl", "createdAt", "updatedAt"],
        properties: {
          sessionId: { type: "string" },
          txHash: { type: "string" },
          network: { type: "string" },
          wsUrl: { type: "string" },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
          traceSnapshot: {
            oneOf: [{ $ref: "#/components/schemas/TraceSnapshot" }, { type: "null" }],
          },
        },
      },

      CreateSessionResponse: {
        type: "object",
        required: ["sessionId", "token", "wsUrl", "createdAt"],
        properties: {
          sessionId: { type: "string" },
          token: { type: "string", description: "JWT Bearer token for subsequent calls." },
          rawToken: { type: "string", description: "Raw bearer token for snapshot/heartbeat." },
          wsUrl: { type: "string" },
          createdAt: { type: "string", format: "date-time" },
        },
      },

      TraceSnapshot: {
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

    responses: {
      BadRequest: {
        description: "Invalid request parameters.",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                statusCode: { type: "integer", example: 400 },
                error: { type: "string", example: "Bad Request" },
                message: { type: "string" },
              },
            },
          },
        },
      },
      Unauthorized: {
        description: "Missing or invalid authentication.",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                statusCode: { type: "integer", example: 401 },
                error: { type: "string", example: "Unauthorized" },
                message: { type: "string" },
              },
            },
          },
        },
      },
      Forbidden: {
        description: "Token does not grant access to this resource.",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                statusCode: { type: "integer", example: 403 },
                error: { type: "string", example: "Forbidden" },
                message: { type: "string" },
              },
            },
          },
        },
      },
      NotFound: {
        description: "Resource not found.",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                statusCode: { type: "integer", example: 404 },
                error: { type: "string", example: "Not Found" },
                message: { type: "string" },
              },
            },
          },
        },
      },
      RateLimited: {
        description: "Too many requests.",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                statusCode: { type: "integer", example: 429 },
                error: { type: "string", example: "Too Many Requests" },
                message: { type: "string" },
              },
            },
          },
        },
      },
    },
  },
} as const;
