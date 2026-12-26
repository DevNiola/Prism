/**
 * OpenAPI specification drift tests covering every server route module.
 *
 * Ensures that:
 *  1. Every route documented in `openapi.ts` corresponds to a live Fastify handler.
 *  2. Every registered server route is either documented in `openapi.ts` or
 *     listed in the explicit, reviewed `UNDOCUMENTED_ROUTE_ALLOWLIST`.
 *  3. Adding a new route or removing/renaming a route without updating
 *     `openapi.ts` fails CI.
 *  4. Every example in `openapi.ts` validates against its declared JSON Schema.
 *  5. Live handler responses match the documented status codes and response schemas.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

// ---------------------------------------------------------------------------
// Explicit, reviewed undocumented-route allowlist
// ---------------------------------------------------------------------------

/**
 * Operational / meta endpoints intentionally excluded from the public OpenAPI
 * paths table. Any other server route MUST be documented in `routes/openapi.ts`.
 */
export const UNDOCUMENTED_ROUTE_ALLOWLIST = new Set<string>([
  // Self-describing OpenAPI specification endpoint
  "GET /v1/openapi.json",
  // Prometheus scrape endpoint (plain-text exposition format for internal monitoring)
  "GET /v1/metrics",
]);

// ---------------------------------------------------------------------------
// Mock external infrastructure (Redis, BullMQ, AI, Metrics) so all route
// modules register and respond cleanly in CI without live services.
// ---------------------------------------------------------------------------

const sessions = new Map<
  string,
  {
    sessionId: string;
    token: string;
    txHash: string;
    network: string;
    wsUrl: string;
    createdAt: string;
    updatedAt: string;
    traceSnapshot: unknown;
  }
>();

vi.mock("../redis", () => ({
  getRedis: vi.fn(() => ({
    ping: vi.fn(async () => "PONG"),
  })),
  incrBy: vi.fn(async () => 1),
  setExpiry: vi.fn(async () => {}),
  cacheGet: vi.fn(async () => null),
  cacheSet: vi.fn(async () => true),
  cacheDel: vi.fn(async () => 1),
  scanKeys: vi.fn(async () => []),
}));

vi.mock("../workers/queue", () => ({
  replayQueue: {
    add: vi.fn(async () => ({ id: "job-42" })),
    getJob: vi.fn(async (jobId: string) =>
      jobId === "job-42"
        ? {
            id: "job-42",
            progress: 50,
            returnvalue: null,
            failedReason: null,
            getState: async () => "active",
          }
        : null,
    ),
    getWaitingCount: vi.fn(async () => 0),
    getActiveCount: vi.fn(async () => 0),
    getFailedCount: vi.fn(async () => 0),
  },
}));

vi.mock("../budget", () => ({
  checkReplayBudget: vi.fn(async () => {}),
  getBudgetStatus: vi.fn(async () => ({
    allowed: true,
    hourly_remaining: 900,
    daily_remaining: 4500,
    concurrent_active: 0,
    concurrent_limit: 5,
    hourly_reset_at: "2026-01-01T01:00:00.000Z",
    daily_reset_at: "2026-01-02T00:00:00.000Z",
  })),
  assertBudgetAvailableForKey: vi.fn(async () => {}),
  recordUsageForKey: vi.fn(async () => {}),
  BudgetExceededError: class BudgetExceededError extends Error {
    hourlyRemaining = 0;
    dailyRemaining = 0;
    retryAfterSeconds = 60;
    resetAt = new Date();
  },
  ConcurrencyLimitError: class ConcurrencyLimitError extends Error {
    currentActive = 1;
    limit = 1;
  },
}));

vi.mock("../budget/tracker", () => ({
  getBudgetStatus: vi.fn(async () => ({
    allowed: true,
    hourly_remaining: 900,
    daily_remaining: 4500,
    concurrent_active: 0,
    concurrent_limit: 5,
    hourly_reset_at: "2026-01-01T01:00:00.000Z",
    daily_reset_at: "2026-01-02T00:00:00.000Z",
  })),
}));

vi.mock("../ai", () => ({
  explainError: vi.fn(async () => ({
    explanation: "Mock explanation",
    suggestions: [],
    tokens_used: 12,
    cached: false,
  })),
  explainErrorStream: vi.fn(async function* () {
    yield "chunk";
  }),
}));

vi.mock("../cache", () => ({
  invalidateByTxHash: vi.fn(async () => 1),
  clearAll: vi.fn(async () => 3),
}));

vi.mock("../cache/manager", () => ({
  invalidateByKey: vi.fn(async () => true),
  getHitMissRatio: vi.fn(() => ({ ratio: 0.75, hits: 3, misses: 1 })),
  getCacheStats: vi.fn(() => ({ hits: 3, misses: 1, sets: 2, invalidations: 0 })),
}));

vi.mock("../metrics", () => ({
  registry: {
    contentType: "text/plain; version=0.0.4",
    metrics: vi.fn(async () => "# HELP prism_up 1\nprism_up 1\n"),
  },
  replayQueueDepth: { set: vi.fn() },
  replayQueueActive: { set: vi.fn() },
  replayQueueFailed: { set: vi.fn() },
  aiBudgetHourlyRemaining: { set: vi.fn() },
  aiBudgetDailyRemaining: { set: vi.fn() },
  aiConcurrentActive: { set: vi.fn() },
  cacheHitsTotal: { inc: vi.fn() },
  cacheMissesTotal: { inc: vi.fn() },
}));

vi.mock("../config", () => ({
  config: {
    port: 3001,
    redisUrl: "redis://localhost:6379",
    sorobanRpcUrl: "https://soroban-testnet.stellar.org",
    gratBinaryPath: "prism",
    jwtSecret: "test-jwt-secret",
    disableSessionAuth: false,
    gracefulShutdownTimeoutMs: 30_000,
    logLevel: "info",
    sessionTtl: 3600,
    ai: {
      apiKey: "test-key",
      apiBaseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      maxTokensPerRequest: 2048,
      temperature: 0.2,
      timeoutMs: 30_000,
    },
    budget: {
      hourlyTokenLimit: 1000,
      dailyTokenLimit: 5000,
      maxConcurrentRequests: 5,
      cpuWarningThresholdPercent: 80,
      memoryWarningThresholdPercent: 80,
      alertWebhookUrl: "",
      perKeyHourlyTokenLimit: 500,
      perKeyDailyTokenLimit: 2500,
    },
    cache: {
      decodeTtl: 300,
      profileTtl: 3600,
      dedupWindowMs: 10_000,
    },
    rateLimit: {
      replayLimit: 100,
      defaultLimit: 100,
      windowSec: 60,
    },
  },
}));

const { healthRoutes } = await import("../routes/health");
const { replayRoutes } = await import("../routes/replay");
const { sessionRoutes } = await import("../routes/session");
const { aiRoutes } = await import("../routes/ai");
const { cacheRoutes } = await import("../routes/cache");
const { metricsRoutes } = await import("../routes/metrics");
const { openapiRoute, openapiDocument } = await import("../routes/openapi");
const { config } = await import("../config");

// ---------------------------------------------------------------------------
// Schema validation & drift detection helpers
// ---------------------------------------------------------------------------

interface JsonSchema {
  type?: string | readonly string[];
  required?: readonly string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  enum?: readonly unknown[];
  minLength?: number;
  minimum?: number;
  maximum?: number;
  format?: string;
  oneOf?: readonly JsonSchema[];
  example?: unknown;
}

const HTTP_METHODS = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "options",
]);

/** Convert Fastify `:param` segments into OpenAPI `{param}` segments. */
function normalizeFastifyPath(url: string): string {
  return url.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

/** Extract canonical `"METHOD /path"` route keys from an OpenAPI document. */
function extractDocumentedRoutes(doc: {
  paths: Record<string, Record<string, unknown>>;
}): Set<string> {
  const routes = new Set<string>();
  for (const [path, methods] of Object.entries(doc.paths)) {
    for (const method of Object.keys(methods)) {
      if (HTTP_METHODS.has(method.toLowerCase())) {
        routes.add(`${method.toUpperCase()} ${path}`);
      }
    }
  }
  return routes;
}

export interface OpenApiDriftReport {
  undocumentedRoutes: string[];
  missingHandlers: string[];
  staleAllowlistEntries: string[];
  redundantAllowlistEntries: string[];
}

export function detectOpenApiDrift(
  registeredRoutes: Set<string>,
  documentedRoutes: Set<string>,
  allowlist: Set<string>,
): OpenApiDriftReport {
  const undocumentedRoutes = [...registeredRoutes]
    .filter((r) => !documentedRoutes.has(r) && !allowlist.has(r))
    .sort();

  const missingHandlers = [...documentedRoutes]
    .filter((r) => !registeredRoutes.has(r))
    .sort();

  const staleAllowlistEntries = [...allowlist]
    .filter((r) => !registeredRoutes.has(r))
    .sort();

  const redundantAllowlistEntries = [...allowlist]
    .filter((r) => documentedRoutes.has(r))
    .sort();

  return {
    undocumentedRoutes,
    missingHandlers,
    staleAllowlistEntries,
    redundantAllowlistEntries,
  };
}

/**
 * Validates a value against a subset of JSON Schema / OpenAPI 3.1 Schema.
 * Returns a list of human-readable error strings (empty when valid).
 */
function validateAgainstSchema(
  value: unknown,
  schema: JsonSchema,
  path = "$",
): string[] {
  const errors: string[] = [];

  if (schema.oneOf && schema.oneOf.length > 0) {
    const anyMatches = schema.oneOf.some(
      (branch) => validateAgainstSchema(value, branch, path).length === 0,
    );
    if (!anyMatches) {
      errors.push(`${path}: value ${JSON.stringify(value)} does not match any oneOf branch`);
    }
    return errors;
  }

  if (schema.type !== undefined) {
    const allowedTypes = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actualType =
      value === null
        ? "null"
        : Array.isArray(value)
          ? "array"
          : typeof value;

    const typeOk = allowedTypes.some((expected) => {
      if (expected === "integer") {
        return typeof value === "number" && Number.isInteger(value);
      }
      return actualType === expected;
    });

    if (!typeOk) {
      errors.push(
        `${path}: expected type ${allowedTypes.join("|")}, got ${actualType} (${JSON.stringify(value)})`,
      );
      return errors;
    }
  }

  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(
      `${path}: value ${JSON.stringify(value)} is not in enum [${schema.enum.join(", ")}]`,
    );
  }

  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(
        `${path}: string length ${value.length} < minLength ${schema.minLength}`,
      );
    }
    if (schema.format === "date-time" && Number.isNaN(Date.parse(value))) {
      errors.push(`${path}: "${value}" is not a valid date-time string`);
    }
  }

  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push(`${path}: ${value} < minimum ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push(`${path}: ${value} > maximum ${schema.maximum}`);
    }
  }

  if (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  ) {
    const record = value as Record<string, unknown>;
    if (schema.required) {
      for (const reqKey of schema.required) {
        if (!(reqKey in record)) {
          errors.push(`${path}: missing required property "${reqKey}"`);
        }
      }
    }
    if (schema.properties) {
      for (const [propName, propSchema] of Object.entries(schema.properties)) {
        if (propName in record) {
          errors.push(
            ...validateAgainstSchema(
              record[propName],
              propSchema,
              `${path}.${propName}`,
            ),
          );
        }
      }
    }
  }

  if (Array.isArray(value) && schema.items) {
    const itemSchema = schema.items;
    value.forEach((item, index) => {
      errors.push(
        ...validateAgainstSchema(item, itemSchema, `${path}[${index}]`),
      );
    });
  }

  return errors;
}

/** Recursively collect and validate every `example` declared inside schemas. */
function collectAndValidateExamples(
  node: unknown,
  path = "openapi",
): string[] {
  const failures: string[] = [];
  if (node === null || typeof node !== "object") {
    return failures;
  }

  if (Array.isArray(node)) {
    node.forEach((item, idx) => {
      failures.push(...collectAndValidateExamples(item, `${path}[${idx}]`));
    });
    return failures;
  }

  const obj = node as Record<string, unknown>;
  if ("example" in obj && ("type" in obj || "oneOf" in obj || "enum" in obj)) {
    failures.push(
      ...validateAgainstSchema(obj.example, obj as JsonSchema, `${path}.example`),
    );
  }

  for (const [key, child] of Object.entries(obj)) {
    if (key === "example") continue;
    failures.push(...collectAndValidateExamples(child, `${path}.${key}`));
  }

  return failures;
}

// ---------------------------------------------------------------------------
// Build full Fastify server mirroring index.ts route registration
// ---------------------------------------------------------------------------

async function buildFullServerApp(): Promise<{
  app: FastifyInstance;
  registeredRoutes: Set<string>;
}> {
  const registeredRoutes = new Set<string>();
  const app = Fastify({ logger: false });

  app.addHook("onRoute", (routeOptions) => {
    const methods = Array.isArray(routeOptions.method)
      ? routeOptions.method
      : [routeOptions.method];

    for (const m of methods) {
      const upper = m.toUpperCase();
      // Fastify automatically registers HEAD handlers alongside GET routes
      if (upper === "HEAD") continue;
      registeredRoutes.add(`${upper} ${normalizeFastifyPath(routeOptions.url)}`);
    }
  });

  // In-memory SessionStore decorator matching index.ts
  const mockSessionStore = {
    async create(opts: { txHash: string; network: string; wsUrl: string }) {
      const sessionId = "sess-drift-1";
      const token = "raw-token-drift-1";
      const now = "2026-01-01T00:00:00.000Z";
      const meta = {
        sessionId,
        token,
        txHash: opts.txHash,
        network: opts.network,
        wsUrl: opts.wsUrl,
        createdAt: now,
        updatedAt: now,
        traceSnapshot: null,
      };
      sessions.set(sessionId, meta);
      return meta;
    },
    async get(sessionId: string) {
      return sessions.get(sessionId) ?? null;
    },
    async updateSnapshot(sessionId: string, snapshot: unknown) {
      const meta = sessions.get(sessionId);
      if (!meta) return false;
      meta.traceSnapshot = snapshot;
      return true;
    },
    async touch(sessionId: string) {
      return sessions.has(sessionId);
    },
    async delete(sessionId: string) {
      return sessions.delete(sessionId);
    },
    async verifyToken(sessionId: string, token: string) {
      return sessions.get(sessionId)?.token === token;
    },
  };

  app.decorate("sessionStore", mockSessionStore);

  // Inline route from index.ts
  app.get("/api/budget-thresholds", async (_request, reply) => {
    return reply.send({
      cpu: config.budget.cpuWarningThresholdPercent,
      memory: config.budget.memoryWarningThresholdPercent,
    });
  });

  app.register(healthRoutes);
  app.register(replayRoutes, { prefix: "/api" });
  app.register(sessionRoutes, { prefix: "/api" });
  app.register(aiRoutes, { prefix: "/api" });
  app.register(cacheRoutes, { prefix: "/api" });
  app.register(metricsRoutes);
  app.register(openapiRoute);

  await app.ready();
  return { app, registeredRoutes };
}

// ---------------------------------------------------------------------------
// Drift test suite
// ---------------------------------------------------------------------------

describe("OpenAPI specification drift checks", () => {
  let app: FastifyInstance;
  let registeredRoutes: Set<string>;
  let servedSpec: typeof openapiDocument;

  beforeAll(async () => {
    const built = await buildFullServerApp();
    app = built.app;
    registeredRoutes = built.registeredRoutes;

    const specRes = await app.inject({ method: "GET", url: "/v1/openapi.json" });
    expect(specRes.statusCode).toBe(200);
    servedSpec = specRes.json();
  });

  afterAll(async () => {
    await app.close();
  });

  it("serves an OpenAPI 3.1.0 document matching the exported spec", () => {
    expect(servedSpec.openapi).toBe("3.1.0");
    expect(Object.keys(servedSpec.paths).sort()).toEqual(
      Object.keys(openapiDocument.paths).sort(),
    );
  });

  it("has zero drift between registered server routes, openapi.ts, and the explicit allowlist", () => {
    const documentedRoutes = extractDocumentedRoutes(
      servedSpec as unknown as { paths: Record<string, Record<string, unknown>> },
    );
    const report = detectOpenApiDrift(
      registeredRoutes,
      documentedRoutes,
      UNDOCUMENTED_ROUTE_ALLOWLIST,
    );

    expect(report.undocumentedRoutes).toEqual([]);
    expect(report.missingHandlers).toEqual([]);
    expect(report.staleAllowlistEntries).toEqual([]);
    expect(report.redundantAllowlistEntries).toEqual([]);
  });

  it("fails drift detection when a route is added without updating openapi.ts", () => {
    const documentedRoutes = extractDocumentedRoutes(
      servedSpec as unknown as { paths: Record<string, Record<string, unknown>> },
    );
    const simulatedRegistered = new Set(registeredRoutes);
    simulatedRegistered.add("POST /api/undocumented-route");

    const report = detectOpenApiDrift(
      simulatedRegistered,
      documentedRoutes,
      UNDOCUMENTED_ROUTE_ALLOWLIST,
    );

    expect(report.undocumentedRoutes).toEqual(["POST /api/undocumented-route"]);
  });

  it("fails drift detection when a documented path has no registered handler", () => {
    const simulatedDocumented = extractDocumentedRoutes(
      servedSpec as unknown as { paths: Record<string, Record<string, unknown>> },
    );
    simulatedDocumented.add("GET /api/removed-endpoint");

    const report = detectOpenApiDrift(
      registeredRoutes,
      simulatedDocumented,
      UNDOCUMENTED_ROUTE_ALLOWLIST,
    );

    expect(report.missingHandlers).toEqual(["GET /api/removed-endpoint"]);
  });

  it("validates every documented example in openapi.ts against its schema", () => {
    const exampleErrors = collectAndValidateExamples(servedSpec);
    expect(exampleErrors).toEqual([]);
  });

  it("verifies live handler status codes and JSON response bodies match OpenAPI response schemas", async () => {
    // Helper to assert an injected response matches the documented schema
    const assertMatchesOpenApi = (
      docPath: keyof typeof openapiDocument.paths,
      method: string,
      statusCode: number,
      body?: unknown,
    ) => {
      const pathEntry = openapiDocument.paths[docPath] as Record<
        string,
        {
          responses: Record<
            string,
            { content?: Record<string, { schema?: JsonSchema }> }
          >;
        }
      >;
      const operation = pathEntry[method.toLowerCase()];
      expect(operation).toBeDefined();

      const responseSpec = operation.responses[String(statusCode)];
      expect(responseSpec).toBeDefined();

      const jsonSchema = responseSpec?.content?.["application/json"]?.schema;
      if (jsonSchema && body !== undefined) {
        const errors = validateAgainstSchema(
          body,
          jsonSchema,
          `${method.toUpperCase()} ${docPath} (${statusCode})`,
        );
        expect(errors).toEqual([]);
      }
    };

    // 1. Health endpoints
    const liveRes = await app.inject({ method: "GET", url: "/health/live" });
    assertMatchesOpenApi("/health/live", "get", liveRes.statusCode, liveRes.json());

    const legacyHealthRes = await app.inject({ method: "GET", url: "/health" });
    assertMatchesOpenApi("/health", "get", legacyHealthRes.statusCode);

    // 2. Budget thresholds
    const thresholdsRes = await app.inject({
      method: "GET",
      url: "/api/budget-thresholds",
    });
    assertMatchesOpenApi(
      "/api/budget-thresholds",
      "get",
      thresholdsRes.statusCode,
      thresholdsRes.json(),
    );

    // 3. Replay endpoints
    const replayOk = await app.inject({
      method: "POST",
      url: "/api/replay",
      payload: { txHash: "a".repeat(64), network: "testnet" },
    });
    assertMatchesOpenApi("/api/replay", "post", replayOk.statusCode, replayOk.json());

    const replayBad = await app.inject({
      method: "POST",
      url: "/api/replay",
      payload: { txHash: "short" },
    });
    assertMatchesOpenApi("/api/replay", "post", replayBad.statusCode, replayBad.json());

    const replayJob = await app.inject({
      method: "GET",
      url: "/api/replay/job-42",
    });
    assertMatchesOpenApi(
      "/api/replay/{jobId}",
      "get",
      replayJob.statusCode,
      replayJob.json(),
    );

    const replayMissing = await app.inject({
      method: "GET",
      url: "/api/replay/missing-job",
    });
    assertMatchesOpenApi(
      "/api/replay/{jobId}",
      "get",
      replayMissing.statusCode,
      replayMissing.json(),
    );

    // 4. Session lifecycle endpoints
    const sessionCreate = await app.inject({
      method: "POST",
      url: "/api/session",
      payload: {
        txHash: "a".repeat(64),
        network: "testnet",
        wsUrl: "ws://localhost:3002",
      },
    });
    const created = sessionCreate.json();
    assertMatchesOpenApi(
      "/api/session",
      "post",
      sessionCreate.statusCode,
      created,
    );

    const sessionGet = await app.inject({
      method: "GET",
      url: `/api/session/${created.sessionId}`,
      headers: { authorization: `Bearer ${created.token}` },
    });
    assertMatchesOpenApi(
      "/api/session/{sessionId}",
      "get",
      sessionGet.statusCode,
      sessionGet.json(),
    );

    const sessionSnap = await app.inject({
      method: "PATCH",
      url: `/api/session/${created.sessionId}/snapshot`,
      headers: { authorization: `Bearer ${created.rawToken}` },
      payload: {
        snapshot: {
          ledger_sequence: 100,
          nodes: [],
          state_diff: [],
          completed: false,
        },
      },
    });
    assertMatchesOpenApi(
      "/api/session/{sessionId}/snapshot",
      "patch",
      sessionSnap.statusCode,
      sessionSnap.json(),
    );

    const sessionRefresh = await app.inject({
      method: "POST",
      url: `/api/session/${created.sessionId}/refresh`,
      headers: { authorization: `Bearer ${created.rawToken}` },
    });
    assertMatchesOpenApi(
      "/api/session/{sessionId}/refresh",
      "post",
      sessionRefresh.statusCode,
      sessionRefresh.json(),
    );

    const sessionHeartbeat = await app.inject({
      method: "POST",
      url: `/api/session/${created.sessionId}/heartbeat`,
      headers: { authorization: `Bearer ${created.rawToken}` },
    });
    assertMatchesOpenApi(
      "/api/session/{sessionId}/heartbeat",
      "post",
      sessionHeartbeat.statusCode,
      sessionHeartbeat.json(),
    );

    const sessionDelete = await app.inject({
      method: "DELETE",
      url: `/api/session/${created.sessionId}`,
      headers: { authorization: `Bearer ${created.rawToken}` },
    });
    assertMatchesOpenApi(
      "/api/session/{sessionId}",
      "delete",
      sessionDelete.statusCode,
    );

    // 5. AI endpoints
    const aiExplainRes = await app.inject({
      method: "POST",
      url: "/api/ai/explain",
      payload: {
        report: { error: "HostError" },
        tx_hash: "abc123",
        network: "testnet",
      },
    });
    assertMatchesOpenApi(
      "/api/ai/explain",
      "post",
      aiExplainRes.statusCode,
      aiExplainRes.json(),
    );

    const aiBudgetRes = await app.inject({
      method: "GET",
      url: "/api/ai/budget",
    });
    assertMatchesOpenApi(
      "/api/ai/budget",
      "get",
      aiBudgetRes.statusCode,
      aiBudgetRes.json(),
    );

    const aiCacheDelOne = await app.inject({
      method: "DELETE",
      url: "/api/ai/cache/abc123",
    });
    assertMatchesOpenApi(
      "/api/ai/cache/{txHash}",
      "delete",
      aiCacheDelOne.statusCode,
      aiCacheDelOne.json(),
    );

    const aiCacheClear = await app.inject({
      method: "DELETE",
      url: "/api/ai/cache",
    });
    assertMatchesOpenApi(
      "/api/ai/cache",
      "delete",
      aiCacheClear.statusCode,
      aiCacheClear.json(),
    );

    // 6. Cache endpoints
    const cacheStatsRes = await app.inject({
      method: "GET",
      url: "/api/cache/stats",
    });
    assertMatchesOpenApi(
      "/api/cache/stats",
      "get",
      cacheStatsRes.statusCode,
      cacheStatsRes.json(),
    );

    const cacheDelKey = await app.inject({
      method: "DELETE",
      url: "/api/cache/sample-key",
    });
    assertMatchesOpenApi(
      "/api/cache/{key}",
      "delete",
      cacheDelKey.statusCode,
      cacheDelKey.json(),
    );
  });
});
