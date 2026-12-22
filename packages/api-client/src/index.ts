/**
 * Typed Prism API client.
 *
 * Generated types live in ./generated.ts (produced by openapi-typescript from
 * apps/server/openapi.json). This module wraps those types with a lightweight
 * fetch-based client that third-party integrators can use directly.
 *
 * @example
 * ```ts
 * import { createPrismClient } from "@prism/api-client";
 * const client = createPrismClient({ baseUrl: "http://localhost:3001" });
 * const health = await client.health.get();
 * ```
 */

// Re-export the generated types so consumers can import them from one place.
export type * from "./generated.js";

export interface PrismClientOptions {
  /** Base URL of the Prism server, e.g. "http://localhost:3001". */
  baseUrl: string;
  /** Optional bearer token for authenticated endpoints. */
  token?: string;
  /** Optional fetch implementation (defaults to global fetch). */
  fetch?: typeof fetch;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

type JsonBody = Record<string, unknown>;

/**
 * Minimal typed fetch wrapper. Each method maps 1:1 to an operationId in the
 * OpenAPI schema so the generated types stay the authoritative source.
 */
export function createPrismClient(options: PrismClientOptions) {
  const { baseUrl, token } = options;
  const fetchImpl = options.fetch ?? globalThis.fetch;

  function headers(extra?: Record<string, string>): Record<string, string> {
    const h: Record<string, string> = {
      "Content-Type": "application/json",
      ...extra,
    };
    if (token) h["Authorization"] = `Bearer ${token}`;
    return h;
  }

  async function request<T>(
    method: string,
    path: string,
    body?: JsonBody,
    opts?: RequestOptions,
  ): Promise<T> {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers: headers(),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: opts?.signal,
    });
    if (!response.ok) {
      throw new Error(`${method} ${path} → ${response.status} ${response.statusText}`);
    }
    return response.json() as Promise<T>;
  }

  return {
    /** GET /health */
    health: {
      get: (opts?: RequestOptions) =>
        request<{ status: string; version: string }>("GET", "/health", undefined, opts),
    },

    /** POST /api/replay */
    replay: {
      create: (opts?: RequestOptions) =>
        request<{ status: string }>("POST", "/api/replay", undefined, opts),

      /** GET /api/replay/:jobId */
      status: (jobId: string, opts?: RequestOptions) =>
        request<{ status: string }>("GET", `/api/replay/${jobId}`, undefined, opts),
    },

    /** Session endpoints */
    session: {
      /** POST /api/session */
      create: (
        body: { txHash: string; network: string; wsUrl: string },
        opts?: RequestOptions,
      ) =>
        request<{ sessionId: string; token: string; wsUrl: string; createdAt: string }>(
          "POST",
          "/api/session",
          body as JsonBody,
          opts,
        ),

      /** GET /api/session/:sessionId */
      get: (sessionId: string, opts?: RequestOptions) =>
        request<{ status: string; session: unknown }>(
          "GET",
          `/api/session/${sessionId}`,
          undefined,
          opts,
        ),

      /** DELETE /api/session/:sessionId */
      delete: (sessionId: string, opts?: RequestOptions) =>
        request<void>("DELETE", `/api/session/${sessionId}`, undefined, opts),

      /** PATCH /api/session/:sessionId/snapshot */
      updateSnapshot: (
        sessionId: string,
        snapshot: {
          ledger_sequence: number;
          nodes: unknown[];
          state_diff: unknown[];
          completed: boolean;
          resource_profile?: unknown;
          error?: string;
        },
        opts?: RequestOptions,
      ) =>
        request<void>("PATCH", `/api/session/${sessionId}/snapshot`, { snapshot } as JsonBody, opts),

      /** POST /api/session/:sessionId/heartbeat */
      heartbeat: (sessionId: string, opts?: RequestOptions) =>
        request<{ status: string; updatedAt: string }>(
          "POST",
          `/api/session/${sessionId}/heartbeat`,
          undefined,
          opts,
        ),
    },

    /** AI endpoints */
    ai: {
      /** POST /api/ai/explain */
      explain: (
        body: { report: unknown; tx_hash: string; network: string },
        opts?: RequestOptions,
      ) => request<unknown>("POST", "/api/ai/explain", body as JsonBody, opts),

      /** GET /api/ai/budget */
      budget: (opts?: RequestOptions) =>
        request<unknown>("GET", "/api/ai/budget", undefined, opts),

      /** DELETE /api/ai/cache/:txHash */
      invalidateCache: (txHash: string, opts?: RequestOptions) =>
        request<{ invalidated: number; tx_hash: string }>(
          "DELETE",
          `/api/ai/cache/${txHash}`,
          undefined,
          opts,
        ),

      /** DELETE /api/ai/cache */
      clearCache: (opts?: RequestOptions) =>
        request<{ invalidated: number }>("DELETE", "/api/ai/cache", undefined, opts),
    },
  };
}
