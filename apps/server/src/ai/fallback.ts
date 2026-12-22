import { randomUUID } from "node:crypto";
import {
  sanitizeUntrustedReport,
  sanitizeUntrustedValue,
} from "./prompts";
import {
  sanitizeMarkdownText,
  validateAIExplanationPayload,
} from "./schema";
import type { AIExplanation } from "./types";

/**
 * Non-AI degradation path.
 *
 * When the AI provider is unavailable, times out, or returns a response that
 * fails schema validation, the route still answers with a deterministic
 * explanation derived from the stored DiagnosticReport itself.  Every field is
 * sanitized and the payload is validated against the same output schema the AI
 * path uses, so clients never have to special-case the degraded shape.
 */

export type FallbackReason =
  | "ai_unavailable"
  | "ai_invalid_response"
  | "ai_input_too_large";

function pickStrings(value: unknown, limit = 5): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry): string => {
      if (typeof entry === "string") {
        return sanitizeMarkdownText(entry);
      }
      if (entry && typeof entry === "object") {
        const record = entry as Record<string, unknown>;
        return sanitizeUntrustedValue(record.description ?? record.message);
      }
      return "";
    })
    .filter((entry) => entry.length > 0)
    .slice(0, limit);
}

/**
 * Build the deterministic fallback explanation from a report JSON payload.
 */
export function buildFallbackExplanation(
  reportJson: string,
  reason: FallbackReason,
): AIExplanation {
  let report: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(reportJson);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      report = sanitizeUntrustedReport(parsed) as Record<string, unknown>;
    }
  } catch {
    report = {};
  }

  const contractError =
    report.contract_error && typeof report.contract_error === "object"
      ? (report.contract_error as Record<string, unknown>)
      : null;

  const errorCode =
    typeof report.error_code === "number" ? String(report.error_code) : "unknown";
  const errorName =
    typeof report.error_name === "string" ? report.error_name : "unknown error";

  const summary = sanitizeMarkdownText(
    sanitizeUntrustedValue(
      typeof report.summary === "string" && report.summary.length > 0
        ? report.summary
        : `Transaction failed with error #${errorCode} (${errorName}).`,
      2_000,
    ),
  );

  const detailedParts: string[] = [
    `The transaction was rejected by the network with error #${errorCode} (${errorName}).`,
  ];

  const category =
    typeof report.error_category === "string" ? report.error_category : "";
  if (category) {
    detailedParts.push(`The failure is categorized as "${category}".`);
  }

  if (contractError) {
    detailedParts.push(
      `The failing contract (${sanitizeUntrustedValue(contractError.contract_id, 120)}) ` +
        `reported error #${sanitizeUntrustedValue(contractError.error_code, 12)}` +
        (typeof contractError.error_name === "string"
          ? ` (${sanitizeUntrustedValue(contractError.error_name, 120)})`
          : "") +
        ".",
    );
  }

  const rootCauses = pickStrings(report.root_causes, 5);
  for (const cause of rootCauses) {
    detailedParts.push(`Possible contributing cause: ${cause}`);
  }

  const relatedErrors = pickStrings(report.related_errors, 5);
  for (const related of relatedErrors) {
    detailedParts.push(`Related error observed: ${related}`);
  }

  detailedParts.push(
    "This explanation was generated locally because the AI explanation service was unavailable or returned an unusable response.",
  );

  const suggestedFixes = pickStrings(report.suggested_fixes, 10);

  const validated = validateAIExplanationPayload({
    summary,
    detailed_explanation: sanitizeMarkdownText(detailedParts.join(" ")),
    suggested_fixes:
      suggestedFixes.length > 0
        ? suggestedFixes
        : [
            "Inspect the transaction result envelope for the exact error code and contract invocation that failed.",
          ],
  });

  return {
    summary: validated.summary,
    detailed_explanation: validated.detailed_explanation,
    suggested_fixes: validated.suggested_fixes,
    tokens_used: 0,
    cached: false,
    request_id: randomUUID(),
    source: "fallback",
    fallback_reason: reason,
  };
}
