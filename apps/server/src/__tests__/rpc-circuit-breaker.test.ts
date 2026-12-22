import { describe, it, expect } from "vitest";
import { CircuitBreaker, CircuitOpenError } from "../rpc/breaker";
import {
  SorobanRpcClient,
  RpcUnavailableError,
  type RpcTransport,
} from "../rpc/client";

// ---------------------------------------------------------------------------
// Test doubles: fault-injecting transport + in-memory cache
// ---------------------------------------------------------------------------
type TransportScript = Array<
  | { kind: "ok"; result?: unknown }
  | { kind: "http-error"; status: number }
  | { kind: "rpc-error"; message: string }
  | { kind: "throw"; message: string }
>;

function makeTransport(script: TransportScript) {
  const calls: string[] = [];
  let index = 0;

  const transport: RpcTransport = async (_url, init) => {
    calls.push(JSON.parse(init.body as string).method as string);
    const step = script[Math.min(index, script.length - 1)];
    index += 1;

    if (!step || step.kind === "ok") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ result: (step as { result?: unknown })?.result ?? {} }),
      };
    }
    if (step.kind === "http-error") {
      return { ok: false, status: step.status, json: async () => ({}) };
    }
    if (step.kind === "rpc-error") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ error: { message: step.message } }),
      };
    }
    throw new Error(step.message);
  };

  return { transport, calls, callsMade: () => calls.length };
}

function makeMemoryCache(seed: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(seed));
  const reads: string[] = [];
  const writes: string[] = [];

  return {
    store,
    reads,
    writes,
    get: async (_type: "decode", fingerprint: string) => {
      reads.push(fingerprint);
      return store.get(fingerprint) ?? null;
    },
    set: async (_type: "decode", fingerprint: string, value: string) => {
      writes.push(fingerprint);
      store.set(fingerprint, value);
    },
  };
}

function buildClient(
  script: TransportScript,
  cacheSeed: Record<string, string> = {},
  overrides: { failureThreshold?: number; resetTimeoutMs?: number } = {},
) {
  const cache = makeMemoryCache(cacheSeed);
  const breaker = new CircuitBreaker({
    name: "test-rpc",
    failureThreshold: overrides.failureThreshold ?? 3,
    resetTimeoutMs: overrides.resetTimeoutMs ?? 20,
  });
  const { transport, callsMade } = makeTransport(script);

  const client = new SorobanRpcClient({
    transport,
    breaker,
    url: "http://rpc.testnet.local",
    timeoutMs: 500,
    cacheGet: cache.get,
    cacheSet: cache.set,
    fingerprintFn: (cacheKey, scope, kind) => `${cacheKey}:${scope}:${kind}`,
  });

  return { client, breaker, cache, callsMade };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Breaker state machine
// ---------------------------------------------------------------------------
describe("CircuitBreaker", () => {
  it("stays closed below the failure threshold", () => {
    const breaker = new CircuitBreaker({
      name: "unit",
      failureThreshold: 3,
      resetTimeoutMs: 1_000,
    });

    breaker.recordFailure();
    breaker.recordFailure();
    expect(breaker.currentState()).toBe("closed");
    expect(breaker.allowsCall()).toBe(true);
  });

  it("opens after the configured number of consecutive failures", () => {
    const breaker = new CircuitBreaker({
      name: "unit",
      failureThreshold: 2,
      resetTimeoutMs: 60_000,
    });

    breaker.recordFailure();
    breaker.recordFailure();
    expect(breaker.currentState()).toBe("open");
    expect(breaker.allowsCall()).toBe(false);
    expect(breaker.snapshot().consecutiveFailures).toBe(2);
  });

  it("resets the failure counter after a success while closed", () => {
    const breaker = new CircuitBreaker({
      name: "unit",
      failureThreshold: 3,
      resetTimeoutMs: 60_000,
    });

    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordSuccess();
    breaker.recordFailure();
    breaker.recordFailure();
    expect(breaker.currentState()).toBe("closed");
  });

  it("moves open → half-open after the reset window and closes on a probe success", async () => {
    const breaker = new CircuitBreaker({
      name: "unit",
      failureThreshold: 1,
      resetTimeoutMs: 10,
    });

    breaker.recordFailure();
    expect(breaker.currentState()).toBe("open");

    await sleep(20);
    expect(breaker.currentState()).toBe("half-open");
    expect(breaker.allowsCall()).toBe(true);

    breaker.recordSuccess();
    expect(breaker.currentState()).toBe("closed");
    expect(breaker.snapshot().totalTransitions).toBe(2);
  });

  it("re-opens when a half-open probe fails", async () => {
    const breaker = new CircuitBreaker({
      name: "unit",
      failureThreshold: 1,
      resetTimeoutMs: 10,
    });

    breaker.recordFailure();
    await sleep(20);
    expect(breaker.currentState()).toBe("half-open");

    breaker.recordFailure();
    expect(breaker.currentState()).toBe("open");
  });
});

// ---------------------------------------------------------------------------
// Client behaviour with a fault-injecting RPC stub
// ---------------------------------------------------------------------------
describe("SorobanRpcClient — breaker integration", () => {
  it("serves the cached decode (flagged stale) while the breaker is open", async () => {
    const cachedDecode = JSON.stringify({ status: "FAILED", errorCode: 8 });
    const { client, breaker, callsMade, cache } = buildClient(
      [
        { kind: "ok", result: { status: "FAILED", errorCode: 8 } },
        { kind: "throw", message: "node unreachable" },
        { kind: "throw", message: "node unreachable" },
        { kind: "throw", message: "node unreachable" },
      ],
      {},
      { failureThreshold: 3, resetTimeoutMs: 5_000 },
    );

    // Prime the decode cache with a successful first call.
    const primed = await client.getTransaction("tx-cache-1", "testnet");
    expect(primed.served_from).toBe("rpc");
    expect(primed.stale).toBe(false);
    expect(cache.writes.length).toBeGreaterThan(0);

    // Drive the breaker open with consecutive upstream failures.
    await expect(client.getTransaction("tx-cache-1", "testnet")).rejects.toThrow(
      RpcUnavailableError,
    );
    await expect(client.getTransaction("tx-cache-1", "testnet")).rejects.toThrow(
      RpcUnavailableError,
    );
    await expect(client.getTransaction("tx-cache-1", "testnet")).rejects.toThrow(
      RpcUnavailableError,
    );
    expect(breaker.currentState()).toBe("open");

    const transportCallsBefore = callsMade();

    // While open, callers get the cached decode with an explicit stale flag and
    // the transport is never contacted.
    const degraded = await client.getTransaction("tx-cache-1", "testnet");
    expect(degraded.served_from).toBe("cache");
    expect(degraded.stale).toBe(true);
    expect(degraded.data).toEqual({ status: "FAILED", errorCode: 8 });
    expect(callsMade()).toBe(transportCallsBefore);
    expect(cache.reads.length).toBeGreaterThan(0);
  });

  it("throws CircuitOpenError when the breaker is open and no cache exists", async () => {
    const { client, breaker } = buildClient(
      [
        { kind: "throw", message: "node unreachable" },
        { kind: "throw", message: "node unreachable" },
      ],
      {},
      { failureThreshold: 2, resetTimeoutMs: 60_000 },
    );

    await expect(client.getTransaction("tx-uncached", "testnet")).rejects.toThrow();
    await expect(client.getTransaction("tx-uncached", "testnet")).rejects.toThrow();
    expect(breaker.currentState()).toBe("open");

    await expect(client.getTransaction("tx-uncached", "testnet")).rejects.toThrow(
      CircuitOpenError,
    );
  });

  it("falls back to the cached decode when a call fails while still closed", async () => {
    const cachedDecode = JSON.stringify({ cached: true });
    const { client } = buildClient(
      [{ kind: "ok", result: { cached: true } }, { kind: "http-error", status: 503 }],
      {},
      { failureThreshold: 5, resetTimeoutMs: 60_000 },
    );

    await client.getTransaction("tx-fallback", "testnet");

    const degraded = await client.getTransaction("tx-fallback", "testnet");
    expect(degraded.served_from).toBe("cache");
    expect(degraded.stale).toBe(true);
    expect(degraded.data).toEqual({ cached: true });
  });

  it("records rpc-error payloads as failures", async () => {
    const { client, breaker } = buildClient(
      [{ kind: "rpc-error", message: "malformed request" }],
      {},
      { failureThreshold: 1, resetTimeoutMs: 60_000 },
    );

    await expect(client.getTransaction("tx-rpc-error", "testnet")).rejects.toThrow(
      /malformed request/,
    );
    expect(breaker.currentState()).toBe("open");
  });

  it("recovers through half-open probing once the reset window elapses", async () => {
    const { client, breaker, callsMade } = buildClient(
      [
        { kind: "throw", message: "node restarting" },
        { kind: "ok", result: { healthy: true } },
      ],
      {},
      { failureThreshold: 1, resetTimeoutMs: 10 },
    );

    await expect(client.getTransaction("tx-recover", "testnet")).rejects.toThrow();
    expect(breaker.currentState()).toBe("open");

    await sleep(20);
    expect(breaker.currentState()).toBe("half-open");

    const recovered = await client.getTransaction("tx-recover", "testnet");
    expect(recovered.served_from).toBe("rpc");
    expect(breaker.currentState()).toBe("closed");
    expect(callsMade()).toBe(2);
  });

  it("allows only one concurrent half-open probe", async () => {
    const { client, breaker, callsMade } = buildClient(
      [
        { kind: "throw", message: "node restarting" },
        { kind: "ok", result: { healthy: true } },
      ],
      {},
      { failureThreshold: 1, resetTimeoutMs: 10 },
    );

    await expect(client.getTransaction("tx-probe", "testnet")).rejects.toThrow();
    await sleep(20);
    expect(breaker.currentState()).toBe("half-open");

    const results = await Promise.allSettled([
      client.getTransaction("tx-probe", "testnet"),
      client.getTransaction("tx-probe", "testnet"),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(callsMade()).toBe(2);
    expect(breaker.currentState()).toBe("closed");
  });
});
