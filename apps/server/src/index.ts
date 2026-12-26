import Fastify from "fastify";
import { randomUUID } from "node:crypto";
import { replayRoutes } from "./routes/replay";
import { healthRoutes } from "./routes/health";
import { sessionRoutes } from "./routes/session";
import { aiRoutes } from "./routes/ai";
import { cacheRoutes } from "./routes/cache";
import { configRoutes } from "./routes/config";
import { openapiRoute } from "./routes/openapi";
import { config, assertValidConfig } from "./config";
import { SessionStore } from "./session-store";
import { shutdownWorker } from "./workers/replay.worker";
import { shutdownReportWorker } from "./workers/report.worker";
import { registerErrorHandler } from "./middleware/error-handler";
import {
  registerApiVersioning,
  SUPPORTED_API_MAJOR_VERSION,
  VERSIONED_PREFIX,
} from "./middleware/version";

// Validate configuration on startup
assertValidConfig(config);

const server = Fastify({
  genReqId(req) {
    const headerId = req.headers["x-request-id"];
    if (typeof headerId === "string" && headerId.trim()) {
      return headerId.trim();
    }
    return randomUUID();
  },
  requestIdHeader: "x-request-id",
  requestIdLogLabel: "request_id",
  logger: {
    level: config.logLevel || "info",
    serializers: {
      req(req) {
        return {
          request_id: req.id,
          method: req.method,
          url: req.url,
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  },
});

// ---------------------------------------------------------------------------
// Distributed Tracing: trace ID propagation (issue #674)
// ---------------------------------------------------------------------------
registerTraceContext(server);

// ---------------------------------------------------------------------------
// Distributed Tracing: Return X-Request-ID header on all responses
// ---------------------------------------------------------------------------
server.addHook("onSend", async (request, reply) => {
  reply.header("X-Request-ID", request.id);
});

// ---------------------------------------------------------------------------
// Request Logging Middleware: log incoming requests with request_id
// ---------------------------------------------------------------------------
server.addHook("onRequest", async (request) => {
  request.log.info({
    request_id: request.id,
    method: request.method,
    url: request.url,
  }, "Incoming request");
});

// ---------------------------------------------------------------------------
// Global Error Handler: normalized envelope, no stack leaks in production
// ---------------------------------------------------------------------------
server.setErrorHandler((error: unknown, request, reply) => {
  const isProduction = process.env.NODE_ENV === "production";
  const err = error as Error & { statusCode?: number; validation?: unknown };

  // Determine status code
  const statusCode =
    typeof err.statusCode === "number"
      ? err.statusCode
      : err.validation
      ? 400
      : 500;

  // Map status code to a short error label
  const errorLabels: Record<number, string> = {
    400: "Bad Request",
    401: "Unauthorized",
    403: "Forbidden",
    404: "Not Found",
    429: "Too Many Requests",
    500: "Internal Server Error",
    502: "Bad Gateway",
    503: "Service Unavailable",
  };
  const errorLabel = errorLabels[statusCode] ?? "Internal Server Error";

  // Safe message: never leak internal details in production for 5xx
  const message =
    statusCode >= 500 && isProduction
      ? "An unexpected error occurred. Please try again later."
      : err.message || errorLabel;

  // Log with appropriate level and request_id
  const logMeta: Record<string, unknown> = {
    request_id: request.id,
    statusCode,
    method: request.method,
    url: request.url,
  };
  if (!isProduction) {
    logMeta.stack = err.stack;
  }

  if (statusCode >= 500) {
    request.log.error({ ...logMeta, err: error }, "Unhandled error");
  } else if (statusCode >= 400) {
    request.log.warn(logMeta, "Client error");
  }

  reply.status(statusCode).send({
    statusCode,
    error: errorLabel,
    message,
    request_id: request.id,
  });
});

// ---------------------------------------------------------------------------
// Bootstrap the session store and attach it as a decorator so every route
// plugin can access the same Redis-backed store instance.
// ---------------------------------------------------------------------------
const sessionStore = new SessionStore(config.redisUrl);

server.decorate("sessionStore", sessionStore);

// Ensure the Redis connection is live before accepting traffic, and close it
// cleanly when the process shuts down.
// Flip readiness to "ready" once the server is fully started.
server.addHook("onReady", async () => {
  // Probe Redis with a 5-second timeout. On failure the server starts in
  // degraded mode; operations fall back to in-memory storage automatically.
  const redisHealthy = await checkStartupHealth(5_000);
  if (redisHealthy) {
    server.log.info("Redis connection healthy on startup.");
  } else {
    server.log.warn(
      "Redis unavailable on startup – server running in degraded mode (in-memory fallback active).",
    );
  }

  // Start the 30-second background health check that will attempt to
  // reconnect and replay any queued mutations when Redis recovers.
  startHealthCheck();

  await sessionStore.connect();
  server.log.info("Session store ready.");
});

server.addHook("onClose", async () => {
  stopHealthCheck();
  await sessionStore.disconnect();
  server.log.info("Session store disconnected from Redis");
});

// ---------------------------------------------------------------------------
// CORS Middleware
// ---------------------------------------------------------------------------
registerErrorHandler(server);

// ---------------------------------------------------------------------------
// API versioning: /api/v1 is the stable surface; the legacy /api alias stays
// mounted (deprecated, with Sunset/Deprecation headers) for the dual-run
// window documented in docs/api-reference.md. Unknown major versions are
// rejected with structured guidance before any route handler runs.
// ---------------------------------------------------------------------------
registerApiVersioning(server);

server.get("/api/budget-thresholds", async (_request, reply) => {
  return reply
    .header("Access-Control-Allow-Origin", "*")
    .send({
      cpu: config.budget.cpuWarningThresholdPercent,
      memory: config.budget.memoryWarningThresholdPercent,
    });
});

server.register(healthRoutes);
server.register(metricsRoutes);
server.register(replayRoutes, { prefix: "/api" });
server.register(sessionRoutes, { prefix: "/api" });
server.register(aiRoutes, { prefix: "/api" });
server.register(cacheRoutes, { prefix: "/api" });
server.register(configRoutes, { prefix: "/api" });
server.register(openapiRoute);

/** Route plugins that make up the versioned API surface. */
const apiRoutePlugins = [
  replayRoutes,
  sessionRoutes,
  aiRoutes,
  cacheRoutes,
  metricsRoutes,
];

// Stable surface: /api/v1/...
for (const plugin of apiRoutePlugins) {
  server.register(plugin, { prefix: VERSIONED_PREFIX });
}

// Deprecated legacy alias: /api/... — kept for the documented dual-run window.
if (config.apiVersioning.legacyAliasEnabled) {
  for (const plugin of apiRoutePlugins) {
    server.register(plugin, { prefix: "/api" });
  }
}
server.log.info(
  { supported_major_version: SUPPORTED_API_MAJOR_VERSION, sunset: config.apiVersioning.sunsetHttpDate },
  "API versioning enabled",
);

// Serve the OpenAPI document at a stable URL.
server.get("/openapi.json", async (_req, reply) => {
  reply.header("Content-Type", "application/json");
  return reply.send(openApiDocument);
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
server.listen({ port: config.port, host: "0.0.0.0" }, (err) => {
  if (err) {
    server.log.error(err);
    process.exit(1);
  }
});

// ---------------------------------------------------------------------------
// Graceful Shutdown on SIGINT / SIGTERM (issue #673)
// ---------------------------------------------------------------------------
let isShuttingDown = false;

async function handleGracefulShutdown(signal: string) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  server.log.info(`Received ${signal}, initiating graceful shutdown...`);

  const timeoutMs = config.gracefulShutdownTimeoutMs || 30_000;
  const forceTimer = setTimeout(() => {
    server.log.error(`Graceful shutdown timed out after ${timeoutMs}ms, force exiting`);
    process.exit(1);
  }, timeoutMs);

  try {
    // 1. Drain and close replay worker queue
    await shutdownWorker(timeoutMs);

    // 2. Drain and close the report rendering worker
    await shutdownReportWorker(timeoutMs);

    // 3. Stop accepting new HTTP requests and close Fastify
    await server.close();

    clearTimeout(forceTimer);
    server.log.info("Server shut down cleanly");
    process.exit(0);
  } catch (err) {
    server.log.error(err, "Error during graceful shutdown");
    clearTimeout(forceTimer);
    process.exit(1);
  }
}

process.on("SIGTERM", () => handleGracefulShutdown("SIGTERM"));
process.on("SIGINT", () => handleGracefulShutdown("SIGINT"));
