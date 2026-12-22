import { z } from "zod";
import { sanitizeUntrustedValue } from "./prompts";

/**
 * Output contract for the AI explain pipeline.
 *
 * Model responses are parsed and validated against this schema before anything
 * is returned to a client; non-conforming responses are rejected instead of
 * being partially trusted.
 */
export const aiExplanationPayloadSchema = z.object({
  summary: z
    .string()
    .min(1, "summary must be a non-empty string")
    .max(2_000, "summary exceeds the 2000-character bound"),
  detailed_explanation: z
    .string()
    .min(1, "detailed_explanation must be a non-empty string")
    .max(8_000, "detailed_explanation exceeds the 8000-character bound"),
  suggested_fixes: z
    .array(
      z
        .string()
        .min(1, "suggested fix entries must be non-empty strings")
        .max(2_000, "suggested fix entries exceed the 2000-character bound"),
    )
    .max(20, "suggested_fixes exceeds 20 entries"),
});

export type AIExplanationPayload = z.infer<typeof aiExplanationPayloadSchema>;

/** Thrown when a model response does not conform to the output schema. */
export class AIResponseValidationError extends Error {
  public readonly issues: string[];

  constructor(issues: string[]) {
    super(`AI response failed schema validation: ${issues.join("; ")}`);
    this.name = "AIResponseValidationError";
    this.issues = issues;
  }
}

/**
 * Validate a decoded model payload. Returns the validated, sanitized payload or
 * throws {@link AIResponseValidationError} listing every violation.
 */
export function validateAIExplanationPayload(
  raw: unknown,
): AIExplanationPayload {
  const result = aiExplanationPayloadSchema.safeParse(raw);
  if (!result.success) {
    throw new AIResponseValidationError(
      result.error.issues.map(
        (issue) => `${issue.path.join(".") || "payload"}: ${issue.message}`,
      ),
    );
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// Client-facing markdown sanitization
// ---------------------------------------------------------------------------

const HTML_TAG_PATTERN = /<\/?[a-zA-Z][^>]*>/g;
const MARKDOWN_LINK_PATTERN = /!?\[([^\]]*)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/g;
const AUTOLINK_PATTERN = /<((?:https?|ftp):\/\/[^>]*)>/g;
const CODE_FENCE_PATTERN = /```/g;

/**
 * Escape/sanitize markdown destined for clients.
 *
 * Raw HTML, links/images, autolinks, and code fences are stripped by default
 * so model- or contract-controlled text cannot smuggle markup into the web UI.
 */
export function sanitizeMarkdownText(input: string): string {
  const bounded = sanitizeUntrustedValue(input, 8_000);
  return bounded
    .replace(HTML_TAG_PATTERN, "")
    .replace(MARKDOWN_LINK_PATTERN, (_match, label: string) => label.trim())
    .replace(AUTOLINK_PATTERN, (_match, url: string) => url)
    .replace(CODE_FENCE_PATTERN, "'''")
    .replace(/\[(?:javascript|data):[^\]]*\]/gi, "")
    .trim();
}

/** Sanitize every client-facing text field of a validated payload. */
export function sanitizeExplanationForClient(
  payload: AIExplanationPayload,
): AIExplanationPayload {
  return {
    summary: sanitizeMarkdownText(payload.summary),
    detailed_explanation: sanitizeMarkdownText(payload.detailed_explanation),
    suggested_fixes: payload.suggested_fixes
      .map((fix) => sanitizeMarkdownText(fix))
      .filter((fix) => fix.length > 0)
      .slice(0, 20),
  };
}

/** Parse, validate, and sanitize a complete model response before delivery. */
export function parseAIExplanationForClient(
  raw: string,
): AIExplanationPayload {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    throw new AIResponseValidationError(["payload: response was not valid JSON"]);
  }
  return sanitizeExplanationForClient(validateAIExplanationPayload(decoded));
}
