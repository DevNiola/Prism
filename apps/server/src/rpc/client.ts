import { config } from "../config";
import { logger } from "../logger";
import { getCache as defaultGetCache, setCache as defaultSetCache } from "../cache";
import { fingerprint as defaultFingerprint } from "../dedup";
import { rpcCallsTotal, rpcStaleCacheResponsesTotal } from "../metrics";
import { CircuitBreaker, CircuitOpenError } from "./breaker";
import type { CircuitBreakerSnapshot, CircuitState } from "./breaker";

/**
 * Server-side Soroban RPC access wrapped in a circuit breaker with a cached
 * decode fallback, so node outages cannot stall replay workers or readiness
 * probes.
 *
 * The transport and cache are injectable, which lets tests drive every breaker
 * transition with a fault-injecting RPC stub instead of a real network.
 */

export interface RpcResponse<T = unknown> {
  /** Payload returned by the RPC node, or the cached payload on fallback. */
  data: T | null;
  /** True when `data` came from the cache while the breaker was open. */
  stale: boolean;
  /** Where the payload came from: "rpc" or "cache". */
  served_from: "rpc" | "cache";
  /** Breaker state at response time. */
  breaker_state: CircuitState;
}

export class RpcUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RpcUnavailableError";
  }
}

export type RpcTransport = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface SorobanRpcOptions {
  transport?: RpcTransport;
  url?: string;
  timeoutMs?: number;
  breaker?: CircuitBreaker;
  /** Cache read used for the cached decode fallback (injectable for tests). */
  cacheGet?: (type: "decode", fingerprint: string) => Promise<string | null>;
  /** Cache write used after successful decode-shaped calls. */
  cacheSet?: (
    type: "decode",
    fingerprint: string,
    value: string,
  ) => Promise<void>;
  /** Fingerprint derivation for cache keys (injectable for tests). */
  fingerprintFn?: (
    cacheKey: string,
    scope: string,
    kind: string,
  ) => string;
}

interface JsonRpcRequest {
  method: string;
  params?: Record<string, unknown>;
  cacheKey?: string;
}

function defaultTransport(url: string, init: Parameters<RpcTransport>[1]) {
  return fetch(url, init);
}

export class SorobanRpcClient {
  private readonly transport: RpcTransport;
  private readonly url: string;
  private readonly timeoutMs: number;
  private readonly cacheGet: (type: "decode", fingerprint: string) => Promise<string | null>;
  private readonly cacheSet: (
    type: "decode",
    fingerprint: string,
    value: string,
  ) => Promise<void>;
  private readonly fingerprintFn: (
    cacheKey: string,
    scope: string,
    kind: string,
  ) => string;
  readonly breaker: CircuitBreaker;

  constructor(options: SorobanRpcOptions = {}) {
    this.transport = options.transport ?? (defaultTransport as RpcTransport);
    this.url = options.url ?? config.sorobanRpcUrl;
    this.timeoutMs = options.timeoutMs ?? config.rpc.timeoutMs;
    this.cacheGet = options.cacheGet ?? defaultGetCache;
    this.cacheSet = options.cacheSet ?? defaultSetCache;
    this.fingerprintFn = options.fingerprintFn ?? defaultFingerprint;
    this.breaker =
      options.breaker ??
      new CircuitBreaker({
        name: "soroban-rpc",
        failureThreshold: config.rpc.breakerFailureThreshold,
        resetTimeoutMs: config.rpc.breakerResetTimeoutMs,
      });
  }

  snapshot(): CircuitBreakerSnapshot {
    return this.breaker.snapshot();
  }

  /**
   * Execute a JSON-RPC call through the breaker.
   *
   * Successful decode-shaped calls are cached under the provided cache key;
   * when the breaker is open, that cache is served back with `stale: true` so
   * callers can flag degraded responses explicitly.
   */
  async call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    options: { cacheKey?: string; network?: string } = {},
  ): Promise<RpcResponse<T>> {
    const cacheFingerprint = options.cacheKey
      ? this.fingerprintFn(options.cacheKey, options.network ?? config.sorobanRpcUrl, "decode")
      : null;

    if (!this.breaker.allowsCall()) {
      rpcCallsTotal.inc({ method, result: "breaker_open" });
      if (cacheFingerprint) {
        const cached = await this.cacheGet("decode", cacheFingerprint);
        if (cached !== null) {
          rpcStaleCacheResponsesTotal.inc();
          logger.warn("Serving stale cached RPC payload with breaker open", {
            method,
            cache_key: options.cacheKey,
            breaker_state: this.breaker.currentState(),
          });
          return {
            data: JSON.parse(cached) as T,
            stale: true,
            served_from: "cache",
            breaker_state: this.breaker.currentState(),
          };
        }
      }
      throw new CircuitOpenError(this.breaker.name);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.transport(this.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Date.now(),
          method,
          params,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new RpcUnavailableError(`RPC returned HTTP ${response.status}`);
      }

      const payload = (await response.json()) as {
        error?: { message?: string };
        result?: T;
      };

      if (payload.error) {
        throw new RpcUnavailableError(
          payload.error.message || `RPC call '${method}' failed`,
        );
      }

      this.breaker.recordSuccess();
      rpcCallsTotal.inc({ method, result: "success" });

      const data = (payload.result ?? null) as T | null;
      if (cacheFingerprint && data !== null) {
        await this.cacheSet("decode", cacheFingerprint, JSON.stringify(data));
      }

      return {
        data,
        stale: false,
        served_from: "rpc",
        breaker_state: this.breaker.currentState(),
      };
    } catch (error) {
      this.breaker.recordFailure();
      rpcCallsTotal.inc({ method, result: "error" });
      logger.warn("Soroban RPC call failed", {
        method,
        error: String(error),
        breaker_state: this.breaker.currentState(),
      });

      // Last resort: a previously cached decode keeps workers unblocked.
      if (cacheFingerprint) {
        const cached = await this.cacheGet("decode", cacheFingerprint);
        if (cached !== null) {
          rpcStaleCacheResponsesTotal.inc();
          return {
            data: JSON.parse(cached) as T,
            stale: true,
            served_from: "cache",
            breaker_state: this.breaker.currentState(),
          };
        }
      }

      throw error instanceof Error ? error : new RpcUnavailableError(String(error));
    } finally {
      clearTimeout(timer);
    }
  }

  /** Convenience wrappers for the methods the server path relies on. */
  getHealth(): Promise<RpcResponse<unknown>> {
    return this.call<{ status?: string }>("getHealth");
  }

  getTransaction(txHash: string, network?: string): Promise<RpcResponse<unknown>> {
    return this.call<unknown>(
      "getTransaction",
      { transactionHash: txHash },
      { cacheKey: txHash, network },
    );
  }
}

/** Shared client used by routes and workers. */
export const sorobanRpc: SorobanRpcClient = new SorobanRpcClient();

export { CircuitBreaker, CircuitOpenError };
