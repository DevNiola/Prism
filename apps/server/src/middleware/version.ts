import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { config } from "../config";

/**
 * API versioning and deprecation policy enforcement.
 *
 * Stable surface: `/api/v1/...`.
 * Legacy alias: `/api/...` (deprecated, served during the dual-run window with
 * `Deprecation`, `Sunset`, and `Link` headers).
 * Unknown major versions (`/api/v2/...` and beyond) are rejected with a
 * structured 404 that tells clients exactly which version to use and where the
 * contract lives.
 */

export const SUPPORTED_API_MAJOR_VERSION =
  config.apiVersioning.supportedMajorVersion;
export const VERSIONED_PREFIX = `/api/v${SUPPORTED_API_MAJOR_VERSION}`;
export const LEGACY_PREFIX = "/api";

export interface UnsupportedVersionEnvelope {
  statusCode: number;
  error: string;
  code: string;
  message: string;
  supported_versions: string[];
  latest_version: string;
  versioned_example: string;
  docs: string;
}

const VERSIONED_PATH_PATTERN = /^\/api\/v(\d+)(\/|$)/;

/** True when the request targets an explicit `/api/vN/...` path. */
export function parseMajorVersion(url: string): number | null {
  const match = VERSIONED_PATH_PATTERN.exec(url.split("?")[0] ?? "");
  return match ? Number(match[1]) : null;
}

/** True for `/api/...` paths that do not pin a major version (legacy alias). */
export function isLegacyAliasPath(url: string): boolean {
  const path = url.split("?")[0] ?? "";
  if (path !== "/api" && !path.startsWith("/api/")) return false;
  const remainder = path.slice("/api".length);
  // Explicitly versioned paths (valid or not) are never treated as legacy;
  // unknown versions are rejected separately by the version guard.
  return !remainder.startsWith("/v");
}

export function buildUnsupportedVersionEnvelope(
  requestedVersion: number,
): UnsupportedVersionEnvelope {
  return {
    statusCode: 404,
    error: "Not Found",
    code: "UNSUPPORTED_API_VERSION",
    message:
      `API major version v${requestedVersion} is not served by this deployment. ` +
      `Use v${SUPPORTED_API_MAJOR_VERSION}: route requests under ${VERSIONED_PREFIX}/ ` +
      `(for example ${VERSIONED_PREFIX}/session) and consult the published contract before migrating.`,
    supported_versions: [`v${SUPPORTED_API_MAJOR_VERSION}`],
    latest_version: `v${SUPPORTED_API_MAJOR_VERSION}`,
    versioned_example: `${VERSIONED_PREFIX}/session`,
    docs: "/v1/openapi.json",
  };
}

function versionedCounterpart(url: string): string {
  const path = url.split("?")[0] ?? "";
  const query = url.includes("?") ? `?${url.split("?")[1]}` : "";
  if (path === LEGACY_PREFIX || path === "/api") return `${VERSIONED_PREFIX}${query}`;
  if (path.startsWith("/api/")) {
    return `${VERSIONED_PREFIX}${path.slice("/api".length)}${query}`;
  }
  return path + query;
}

function attachLegacyAliasHeaders(request: FastifyRequest, reply: FastifyReply): void {
  const sunset = config.apiVersioning.sunsetHttpDate;
  reply.header("Deprecation", `@${Math.floor(Date.now() / 1000)}`);
  reply.header("Sunset", sunset);
  reply.header("X-API-Version", `v${SUPPORTED_API_MAJOR_VERSION} (legacy alias, deprecated)`);
  reply.header(
    "Link",
    `<${versionedCounterpart(request.url)}>; rel="successor-version", </v1/openapi.json>; rel="deprecation"`,
  );
  reply.header(
    "Warning",
    '299 - "The unversioned /api prefix is deprecated; migrate to /api/v1 before the Sunset date."',
  );
}

/**
 * Registers the versioning hooks on the application:
 * - an onRequest guard rejecting unknown major versions with structured guidance
 * - an onRequest hook attaching deprecation headers to each legacy route
 */
export function registerApiVersioning(app: FastifyInstance): void {
  app.addHook("onRequest", async (request, reply) => {
    const path = (request.url ?? "").split("?")[0] ?? "";

    // Only guard paths inside the API namespace.
    if (!path.startsWith("/api/") && path !== "/api") return;

    const requestedVersion = parseMajorVersion(request.url);
    if (requestedVersion !== null && requestedVersion !== SUPPORTED_API_MAJOR_VERSION) {
      const envelope = buildUnsupportedVersionEnvelope(requestedVersion);
      request.log.warn(
        {
          request_id: request.id,
          requested_version: `v${requestedVersion}`,
          supported_versions: envelope.supported_versions,
        },
        "Rejected request for an unsupported API major version",
      );
      return reply.status(404).send(envelope);
    }

    if (isLegacyAliasPath(request.url)) {
      attachLegacyAliasHeaders(request, reply);
    }
  });
}
