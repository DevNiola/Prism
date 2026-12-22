import { timingSafeEqual, createHmac, randomBytes } from "node:crypto";
import type { FastifyRequest, FastifyReply } from "fastify";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
export interface AuthConfig {
  /** Token TTL in milliseconds. Tokens older than this are rejected. */
  tokenTtlMs: number;
  /** Allowed clock-skew tolerance in milliseconds. */
  clockSkewMs: number;
  /**
   * All currently valid signing secrets.
   * The first entry is the primary (used for new token issuance).
   * Remaining entries are accepted during verification to support
   * zero-downtime key rotation.
   */
  secrets: string[];
}

export const DEFAULT_AUTH_CONFIG: AuthConfig = {
  tokenTtlMs: Number(process.env.TOKEN_TTL_MS) || 3_600_000, // 1 hour
  clockSkewMs: Number(process.env.TOKEN_CLOCK_SKEW_MS) || 30_000, // 30 s
  secrets: (process.env.AUTH_SECRETS ?? process.env.AUTH_SECRET ?? "dev-secret")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
};

// ---------------------------------------------------------------------------
// Token structure
//
// A signed token is:  <base64url(payload_json)>.<signature_hex>
// payload: { sub: string, iat: number, exp: number }
// ---------------------------------------------------------------------------
export interface TokenPayload {
  /** Subject — e.g. an API key identifier or session ID. */
  sub: string;
  /** Issued-at timestamp (Unix milliseconds). */
  iat: number;
  /** Expiry timestamp (Unix milliseconds). */
  exp: number;
}

export type TokenVerifyResult =
  | { valid: true; payload: TokenPayload }
  | {
      valid: false;
      reason: "expired" | "invalid_signature" | "malformed" | "not_yet_valid";
    };

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function sign(data: string, secret: string): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

// ---------------------------------------------------------------------------
// Token issuance
// ---------------------------------------------------------------------------

/**
 * Issue a signed token for the given subject.
 * Always uses the primary (first) secret in `config.secrets`.
 */
export function issueToken(
  sub: string,
  config: AuthConfig = DEFAULT_AUTH_CONFIG,
): string {
  const now = Date.now();
  const payload: TokenPayload = {
    sub,
    iat: now,
    exp: now + config.tokenTtlMs,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = sign(payloadB64, config.secrets[0]);
  return `${payloadB64}.${sig}`;
}

// ---------------------------------------------------------------------------
// Token verification
// ---------------------------------------------------------------------------

/**
 * Verify a token against all known secrets (supports rotation window).
 *
 * Security properties:
 * - Constant-time comparison via `timingSafeEqual` — buffer-length inequality
 *   is handled before the constant-time path to prevent length-based leakage.
 * - The raw token value is never logged or included in the returned error.
 */
export function verifyToken(
  token: string,
  config: AuthConfig = DEFAULT_AUTH_CONFIG,
  nowMs: number = Date.now(),
): TokenVerifyResult {
  // Structural check — exactly one dot, two non-empty parts
  const dotIndex = token.indexOf(".");
  if (dotIndex <= 0 || dotIndex === token.length - 1) {
    return { valid: false, reason: "malformed" };
  }
  // Reject tokens that contain more than one dot
  if (token.indexOf(".", dotIndex + 1) !== -1) {
    return { valid: false, reason: "malformed" };
  }

  const payloadB64 = token.slice(0, dotIndex);
  const providedSig = token.slice(dotIndex + 1);

  // Parse payload — do not log on failure
  let payload: TokenPayload;
  try {
    const decoded = Buffer.from(payloadB64, "base64url").toString("utf8");
    payload = JSON.parse(decoded) as TokenPayload;
  } catch {
    return { valid: false, reason: "malformed" };
  }

  if (
    typeof payload.sub !== "string" ||
    typeof payload.iat !== "number" ||
    typeof payload.exp !== "number"
  ) {
    return { valid: false, reason: "malformed" };
  }

  // Check expiry (clock-skew tolerance applied)
  if (nowMs > payload.exp + config.clockSkewMs) {
    return { valid: false, reason: "expired" };
  }

  // Reject tokens issued too far in the future (beyond skew)
  if (payload.iat > nowMs + config.clockSkewMs) {
    return { valid: false, reason: "not_yet_valid" };
  }

  // Verify signature against ALL secrets to support the rotation window.
  // Constant-time comparison: reject immediately only if buffer lengths differ
  // (which leaks no secret information), then use timingSafeEqual for the
  // actual comparison.
  const sigBuf = Buffer.from(providedSig, "hex");
  let signatureValid = false;

  for (const secret of config.secrets) {
    const expected = sign(payloadB64, secret);
    const expectedBuf = Buffer.from(expected, "hex");
    if (sigBuf.length === expectedBuf.length) {
      if (timingSafeEqual(sigBuf, expectedBuf)) {
        signatureValid = true;
        break;
      }
    }
  }

  if (!signatureValid) {
    return { valid: false, reason: "invalid_signature" };
  }

  return { valid: true, payload };
}

// ---------------------------------------------------------------------------
// Fastify preHandler middleware
// ---------------------------------------------------------------------------

export interface AuthenticatedRequest extends FastifyRequest {
  authPayload?: TokenPayload;
}

/**
 * Returns a Fastify preHandler hook that validates Bearer tokens.
 *
 * On success: attaches `request.authPayload` for downstream handlers.
 * On failure: responds 401 with a structured error; the token value is never
 *   included in logs or error responses — only safe enum reason codes are used.
 */
export function createAuthMiddleware(config: AuthConfig = DEFAULT_AUTH_CONFIG) {
  return async function authMiddleware(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const authHeader = request.headers.authorization;

    if (!authHeader) {
      await reply.status(401).send({
        error: "Unauthorized",
        message: "Missing Authorization header",
      });
      return;
    }

    // Extract Bearer token without logging it
    const match = /^Bearer\s+(.+)$/i.exec(authHeader);
    if (!match || !match[1]) {
      await reply.status(401).send({
        error: "Unauthorized",
        message: "Authorization header must use Bearer scheme",
      });
      return;
    }

    const token = match[1];
    const result = verifyToken(token, config);

    if (!result.valid) {
      const reasonMessages: Record<typeof result.reason, string> = {
        expired: "Token has expired",
        invalid_signature: "Token signature is invalid",
        malformed: "Token is malformed",
        not_yet_valid: "Token is not yet valid",
      };
      await reply.status(401).send({
        error: "Unauthorized",
        // reason code is safe to expose; raw token value is never included
        message: reasonMessages[result.reason],
        code: result.reason,
      });
      return;
    }

    // Attach payload for downstream use; never attach the raw token string
    (request as AuthenticatedRequest).authPayload = result.payload;
  };
}

// ---------------------------------------------------------------------------
// Key rotation helper
// ---------------------------------------------------------------------------

/**
 * Generate a cryptographically random secret suitable for use in AUTH_SECRETS.
 * Default byte length is 32, producing a 64-character hex string.
 */
export function generateSecret(byteLength = 32): string {
  return randomBytes(byteLength).toString("hex");
}
