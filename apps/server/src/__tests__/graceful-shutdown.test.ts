/**
 * Tests for issue #673 – graceful shutdown draining.
 *
 * Verifies:
 *   - Readiness state transitions (ready → draining → stopped).
 *   - Health route returns 503 during draining.
 *   - WebSocket connections receive close code 1001 on drain.
 *   - Worker is called with the right timeout budget.
 *   - Shutdown survives a worker drain timeout.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Fastify, { FastifyInstance } from "fastify";
import { EventEmitter } from "node:events";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock("../workers/queue", () => ({
  replayQueue: {
    getWaitingCount: vi.fn(async () => 0),
    getActiveCount: vi.fn(async () => 0),
    pause: vi.fn(async () => {}),
  },
}));

vi.mock("../redis", () => ({
  getRedis: vi.fn(() => ({ ping: vi.fn(async () => "PONG") })),
  incrBy: vi.fn(async () => 1),
  setExpiry: vi.fn(async () => {}),
}));

vi.mock("../config", () => ({
  config: {
    port: 3001,
    redisUrl: "redis://localhost:6379",
    sorobanRpcUrl: "https://soroban-testnet.stellar.org",
    gratBinaryPath: "grat",
    logLevel: "silent",
    jwtSecret: "test-secret",
    disableSessionAuth: true,
    gracefulShutdownTimeoutMs: 5000,
    ai: { apiKey: "", apiBaseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", maxTokensPerRequest: 2048, temperature: 0.2, timeoutMs: 30000 },
    budget: { hourlyTokenLimit: 100000, dailyTokenLimit: 1000000, maxConcurrentRequests: 5, cpuWarningThresholdPercent: 80, memoryWarningThresholdPercent: 80, alertWebhookUrl: "" },
    cache: { decodeTtl: 300, profileTtl: 3600, dedupWindowMs: 10000 },
    rateLimit: { replayLimit: 5, defaultLimit: 100, windowSec: 60 },
  },
  assertValidConfig: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Import SUT
// ---------------------------------------------------------------------------

import {
  getReadinessState,
  setReadinessState,
  drainWebSocketConnections,
  gracefulShutdown,
} from "../shutdown";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a minimal Fastify app with the health routes registered. */
async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  const { healthRoutes } = await import("../routes/health");
  await app.register(healthRoutes);
  await app.ready();
  return app;
}

/** Create a mock WebSocket that emits events like the real ws library does. */
function mockWs(readyState = 1 /* OPEN */) {
  const em = new EventEmitter() as any;
  em.readyState = readyState;
  em.CLOSED = 3;
  em.CLOSING = 2;
  em.closed = false;
  em.closedWith = null as { code: number; reason: string } | null;
  em.terminated = false;
  em.close = vi.fn((code: number, reason: string) => {
    em.closedWith = { code, reason };
    // Simulate async close.
    setImmediate(() => em.emit("close", code, reason));
  });
  em.terminate = vi.fn(() => {
    em.terminated = true;
  });
  return em;
}

/** Create a minimal mock WebSocketServer. */
function mockWss(sockets: ReturnType<typeof mockWs>[] = []) {
  return {
    clients: new Set(sockets),
  } as any;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("readiness state", () => {
  beforeEach(() => setReadinessState("ready"));

  it("starts at ready", () => {
    expect(getReadinessState()).toBe("ready");
  });

  it("transitions ready → draining → stopped", () => {
    setReadinessState("draining");
    expect(getReadinessState()).toBe("draining");
    setReadinessState("stopped");
    expect(getReadinessState()).toBe("stopped");
  });
});

describe("health route readiness integration", () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    setReadinessState("ready");
    app = await buildApp();
  });
  afterEach(async () => {
    setReadinessState("ready");
    await app.close();
  });

  it("returns 503 with status=draining when readiness is draining", async () => {
    setReadinessState("draining");
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(503);
    const body = res.json();
    expect(body.status).toBe("draining");
    expect(body.readiness).toBe("draining");
  });

  it("returns 503 with status=draining when readiness is stopped", async () => {
    setReadinessState("stopped");
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(503);
  });

  it("readyz returns 200 when ready", async () => {
    setReadinessState("ready");
    const res = await app.inject({ method: "GET", url: "/readyz" });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("ready");
  });

  it("readyz returns 503 when draining", async () => {
    setReadinessState("draining");
    const res = await app.inject({ method: "GET", url: "/readyz" });
    expect(res.statusCode).toBe(503);
  });
});

describe("drainWebSocketConnections", () => {
  it("closes each connected socket with code 1001", async () => {
    const ws1 = mockWs();
    const ws2 = mockWs();
    const wss = mockWss([ws1, ws2]);

    await drainWebSocketConnections(wss, 1_000);

    expect(ws1.close).toHaveBeenCalledWith(1001, expect.any(String));
    expect(ws2.close).toHaveBeenCalledWith(1001, expect.any(String));
  });

  it("skips already-closed sockets", async () => {
    const ws = mockWs(3 /* CLOSED */);
    const wss = mockWss([ws]);

    await drainWebSocketConnections(wss, 500);

    expect(ws.close).not.toHaveBeenCalled();
  });

  it("terminates sockets that do not close within the timeout", async () => {
    const ws = mockWs();
    // Override close to never emit the 'close' event.
    ws.close = vi.fn();
    const wss = mockWss([ws]);

    await drainWebSocketConnections(wss, 50 /* very short timeout */);

    expect(ws.terminate).toHaveBeenCalled();
  });

  it("handles an empty client set without throwing", async () => {
    const wss = mockWss([]);
    await expect(drainWebSocketConnections(wss, 500)).resolves.not.toThrow();
  });
});

describe("gracefulShutdown orchestration", () => {
  beforeEach(() => setReadinessState("ready"));
  afterEach(() => setReadinessState("ready"));

  it("flips state to draining then stopped", async () => {
    const app = Fastify({ logger: false });
    await app.ready();

    const shutdownWorkerFn = vi.fn(async () => ({ completed: 1, remaining: 0 }));

    await gracefulShutdown({ server: app, shutdownWorkerFn, timeoutMs: 5_000 });

    expect(getReadinessState()).toBe("stopped");
  });

  it("calls shutdownWorkerFn with half the total timeout budget", async () => {
    const app = Fastify({ logger: false });
    await app.ready();

    const shutdownWorkerFn = vi.fn(async (_ms: number) => ({ completed: 0, remaining: 0 }));

    await gracefulShutdown({ server: app, shutdownWorkerFn, timeoutMs: 10_000 });

    // The worker should receive ~50 % of the total timeout.
    const calledWith = shutdownWorkerFn.mock.calls[0][0] as number;
    expect(calledWith).toBe(5_000);
  });

  it("drains WebSocket connections with code 1001 before stopping", async () => {
    const app = Fastify({ logger: false });
    await app.ready();

    const ws = mockWs();
    const wss = mockWss([ws]);
    const shutdownWorkerFn = vi.fn(async () => ({ completed: 0, remaining: 0 }));

    await gracefulShutdown({ server: app, wss, shutdownWorkerFn, timeoutMs: 5_000 });

    expect(ws.close).toHaveBeenCalledWith(1001, expect.any(String));
  });

  it("completes even when the worker drain times out", async () => {
    const app = Fastify({ logger: false });
    await app.ready();

    // Worker never resolves within the given window.
    const shutdownWorkerFn = vi.fn(
      () => new Promise<{ completed: number; remaining: number }>((resolve) => setTimeout(() => resolve({ completed: 0, remaining: 1 }), 999_999)),
    );

    // Use a very short timeout so the test does not stall.
    await expect(
      gracefulShutdown({ server: app, shutdownWorkerFn, timeoutMs: 200 }),
    ).resolves.not.toThrow();
  });
});
