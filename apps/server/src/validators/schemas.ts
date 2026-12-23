/**
 * Shared Zod-style validation schemas and helpers for query parameters.
 * We use plain TypeScript + JSON Schema (Fastify-compatible) so no extra
 * runtime dependency is needed.
 */

export const ALLOWED_NETWORKS = [
  "mainnet",
  "testnet",
  "futurenet",
  "standalone",
  "local",
] as const;

export type AllowedNetwork = (typeof ALLOWED_NETWORKS)[number];

export const ALLOWED_ERROR_SEVERITIES = ["none", "warning", "error", "fatal"] as const;
export type ErrorSeverity = (typeof ALLOWED_ERROR_SEVERITIES)[number];

/** Maximum number of sessions that can be returned per page. */
export const SESSION_PAGE_SIZE_MAX = 100;
/** Default page size when the caller does not specify one. */
export const SESSION_PAGE_SIZE_DEFAULT = 20;

// ---------------------------------------------------------------------------
// JSON Schema used by Fastify's built-in AJV validator for
// GET /api/sessions  (session history list endpoint)
// ---------------------------------------------------------------------------
export const sessionHistoryQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    /** Opaque cursor returned by the previous page. */
    cursor: { type: "string", minLength: 1 },
    /** Number of records per page (1–100, default 20). */
    limit: {
      type: "integer",
      minimum: 1,
      maximum: SESSION_PAGE_SIZE_MAX,
      default: SESSION_PAGE_SIZE_DEFAULT,
    },
    /** Filter: Stellar network name. */
    network: {
      type: "string",
      enum: ALLOWED_NETWORKS as unknown as string[],
    },
    /** Filter: match sessions that ended with this error code (hex tx-hash prefix or symbolic name). */
    errorCode: { type: "string", minLength: 1, maxLength: 64 },
    /** Filter: minimum error severity to include. */
    errorSeverity: {
      type: "string",
      enum: ALLOWED_ERROR_SEVERITIES as unknown as string[],
    },
    /** Filter: ISO-8601 lower bound for createdAt (inclusive). */
    from: { type: "string", format: "date-time" },
    /** Filter: ISO-8601 upper bound for createdAt (inclusive). */
    to: { type: "string", format: "date-time" },
  },
} as const;

/** TypeScript type inferred from the query schema above. */
export interface SessionHistoryQuery {
  cursor?: string;
  limit?: number;
  network?: AllowedNetwork;
  errorCode?: string;
  errorSeverity?: ErrorSeverity;
  from?: string;
  to?: string;
}

// ---------------------------------------------------------------------------
// Cursor helpers
// ---------------------------------------------------------------------------

export interface CursorPayload {
  createdAt: string;
  sessionId: string;
}

/**
 * Encode a cursor from the last item of the current page so it is opaque to
 * the caller but stable under concurrent inserts (uses createdAt + sessionId).
 */
export function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

/**
 * Decode a cursor string.  Returns null when the value is malformed so the
 * caller can return a 400.
 */
export function decodeCursor(raw: string): CursorPayload | null {
  try {
    const decoded = Buffer.from(raw, "base64url").toString("utf-8");
    const parsed = JSON.parse(decoded) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      "createdAt" in parsed &&
      "sessionId" in parsed &&
      typeof (parsed as any).createdAt === "string" &&
      typeof (parsed as any).sessionId === "string"
    ) {
      return parsed as CursorPayload;
    }
    return null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Filter helpers
// ---------------------------------------------------------------------------

/**
 * Validate and parse `from` / `to` date-time strings.
 * Returns an ISO string or null; throws a descriptive Error on bad input.
 */
export function parseDateTime(raw: string | undefined, fieldName: string): Date | null {
  if (!raw) return null;
  const d = new Date(raw);
  if (isNaN(d.getTime())) {
    throw new Error(`Invalid '${fieldName}': expected an ISO-8601 date-time string, got '${raw}'`);
  }
  return d;
}

/**
 * Validate that `from` is not after `to` when both are supplied.
 */
export function validateDateRange(from: Date | null, to: Date | null): void {
  if (from && to && from > to) {
    throw new Error("'from' must be earlier than or equal to 'to'");
  }
}
