import { createHash } from "node:crypto";
import type {
  AuthEntryInfo,
  DiagnosticReport,
  RenderedReportMeta,
} from "./types";

/**
 * Deterministic Markdown rendering for stored DiagnosticReports.
 *
 * Rules that keep output stable and comparable across runs:
 *   - No wall-clock timestamps, UUIDs, or other per-call values.
 *   - Fixed section order; arrays render in report order.
 *   - Every interpolated string is sanitized and escaped, so contract-
 *     controlled values can never break out of a table cell or code fence.
 */

export const REPORT_TEMPLATE_VERSION = "report-md-v1";

/** Hard cap on any single interpolated string (defensive size bound). */
const MAX_FIELD_LENGTH = 4_000;

// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E]/g;
const ZERO_WIDTH_JOINERS = /[\u2060-\u2064\uFEFF]/g;

/**
 * Sanitize an untrusted string before it touches the rendered document.
 * Strips control characters, bidi overrides, and zero-width joiners that can
 * smuggle content past human review.
 */
export function sanitizeReportText(input: unknown): string {
  if (typeof input !== "string") return "";
  const stripped = input
    .replace(CONTROL_CHARACTERS, " ")
    .replace(ZERO_WIDTH_JOINERS, "");
  return stripped.length > MAX_FIELD_LENGTH
    ? `${stripped.slice(0, MAX_FIELD_LENGTH)}…[truncated]`
    : stripped;
}

/** Escape a value so it is safe inside a Markdown table cell. */
export function escapeTableCell(input: unknown): string {
  return sanitizeReportText(input)
    .replace(/\|/g, "\\|")
    .replace(/`/g, "\\`")
    .replace(/\r?\n/g, " ")
    .trim();
}

/** Escape a value for fenced code blocks by defusing the fence marker. */
function escapeCodeValue(input: unknown): string {
  return sanitizeReportText(input).replace(/```/g, "``\u200b`");
}

function toDisplay(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number") return String(value);
  return escapeTableCell(value);
}

function heading(level: number, text: string): string {
  return `${"#".repeat(Math.min(6, Math.max(1, level)))} ${text}`;
}

function bytes(value?: number): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${value.toLocaleString("en-US")} B`;
}

function instructions(value?: number): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US");
}

function pct(used?: number, limit?: number): string {
  if (typeof used !== "number" || typeof limit !== "number" || limit <= 0) {
    return "—";
  }
  return `${((used / limit) * 100).toFixed(2)}%`;
}

function renderAuthEntries(entries: AuthEntryInfo[] | undefined): string[] {
  if (!entries || entries.length === 0) return [];
  const lines = [
    "| # | Type | Address | Contract |",
    "|---|------|---------|----------|",
  ];
  entries.forEach((entry, index) => {
    lines.push(
      `| ${index + 1} | ${escapeTableCell(entry.auth_type)} | ${escapeTableCell(
        entry.address,
      )} | ${toDisplay(entry.contract_id)} |`,
    );
  });
  return lines;
}

function renderResourceProfile(report: DiagnosticReport): string[] {
  const resources = report.transaction_context?.resources;
  if (!resources) return [];

  const rows: Array<[string, string, string, string]> = [
    [
      "CPU instructions",
      instructions(resources.cpu_instructions_used),
      instructions(resources.cpu_instructions_limit),
      pct(resources.cpu_instructions_used, resources.cpu_instructions_limit),
    ],
    [
      "Memory",
      bytes(resources.memory_bytes_used),
      bytes(resources.memory_bytes_limit),
      pct(resources.memory_bytes_used, resources.memory_bytes_limit),
    ],
    [
      "Ledger reads",
      bytes(resources.read_bytes),
      bytes(resources.read_bytes_limit),
      pct(resources.read_bytes, resources.read_bytes_limit),
    ],
    [
      "Ledger writes",
      bytes(resources.write_bytes),
      bytes(resources.write_bytes_limit),
      pct(resources.write_bytes, resources.write_bytes_limit),
    ],
  ];

  return [
    "| Resource | Used | Limit | Utilization |",
    "|----------|------|-------|--------------|",
    ...rows.map((row) => `| ${row.join(" | ")} |`),
  ];
}

function renderMetadata(report: DiagnosticReport, meta: RenderedReportMeta): string[] {
  const context = report.transaction_context ?? null;
  const rows: Array<[string, string]> = [
    ["Error category", toDisplay(report.error_category)],
    ["Error code", toDisplay(report.error_code)],
    ["Error name", toDisplay(report.error_name)],
    ["Severity", toDisplay(report.severity)],
    ["Transaction hash", toDisplay(meta.txHash ?? context?.tx_hash)],
    ["Network", toDisplay(meta.network)],
    ["Ledger sequence", toDisplay(context?.ledger_sequence)],
    ["Invoked function", toDisplay(context?.function_name)],
    ["Failing contract", toDisplay(report.failing_contract_id)],
    ["Protocol version", toDisplay(report.protocol_version)],
  ];

  return [
    "| Field | Value |",
    "|-------|-------|",
    ...rows.map(([field, value]) => `| ${field} | ${value} |`),
  ];
}

function renderNestedReports(report: DiagnosticReport): string[] {
  const nested = report.nested_reports ?? [];
  if (nested.length === 0) return [];

  const lines: string[] = [heading(2, "Nested operation failures")];
  nested.forEach((nestedReport, index) => {
    lines.push(
      `${heading(3, `Operation ${index + 1}`)}`,
      ...renderReportBody(nestedReport, {}),
      "",
    );
  });
  return lines;
}

function renderReportBody(
  report: DiagnosticReport,
  meta: RenderedReportMeta,
): string[] {
  const lines: string[] = [];

  lines.push(
    heading(1, "Prism diagnostic report"),
    "",
    ...renderMetadata(report, meta),
  );

  lines.push("", heading(2, "Summary"), "", escapeCodeValue(report.summary));

  lines.push(
    "",
    heading(2, "Detailed explanation"),
    "",
    escapeCodeValue(report.detailed_explanation),
  );

  const causes = report.root_causes ?? [];
  lines.push("", heading(2, "Root causes"));
  if (causes.length === 0) {
    lines.push("", "_No root causes were attributed for this failure._");
  } else {
    lines.push(
      "",
      "| # | Likelihood | Root cause |",
      "|---|------------|------------|",
      ...causes.map(
        (cause, index) =>
          `| ${index + 1} | ${toDisplay(cause.likelihood)} | ${escapeTableCell(
            cause.description,
          )} |`,
      ),
    );
  }

  const fixes = report.suggested_fixes ?? [];
  lines.push("", heading(2, "Suggested fixes"));
  if (fixes.length === 0) {
    lines.push("", "_No fixes were suggested for this failure._");
  } else {
    lines.push("");
    fixes.forEach((fix, index) => {
      const difficulty = fix.difficulty ? ` (difficulty: ${escapeTableCell(fix.difficulty)})` : "";
      lines.push(
        `${index + 1}. ${escapeTableCell(fix.description)}${difficulty}` +
          (fix.requires_upgrade ? " — requires a contract upgrade" : ""),
      );
    });
  }

  const contractError = report.contract_error;
  if (contractError) {
    lines.push(
      "",
      heading(2, "Contract-resolved error"),
      "",
      "```",
      `contract: ${escapeCodeValue(contractError.contract_id)}`,
      `code: ${toDisplay(contractError.error_code)}`,
      `name: ${toDisplay(contractError.error_name)}`,
      `docs: ${escapeCodeValue(contractError.doc_comment ?? "")}`,
      "```",
    );
  }

  const resourceLines = renderResourceProfile(report);
  if (resourceLines.length > 0) {
    lines.push("", heading(2, "Resource profile"), "", ...resourceLines);
  }

  const authLines = renderAuthEntries(report.auth_entries);
  if (authLines.length > 0) {
    lines.push("", heading(2, "Authorization entries"), "", ...authLines);
  }

  const signatures = report.auth_signatures ?? [];
  if (signatures.length > 0) {
    lines.push(
      "",
      heading(2, "Authorization signatures"),
      "",
      ...signatures.map((signature) => `- ${escapeTableCell(signature)}`),
    );
  }

  const related = report.related_errors ?? [];
  if (related.length > 0) {
    lines.push(
      "",
      heading(2, "Related errors"),
      "",
      ...related.map((error) => `- ${escapeTableCell(error)}`),
    );
  }

  const attribution = report.cross_contract_attribution;
  if (attribution) {
    lines.push(
      "",
      heading(2, "Cross-contract attribution"),
      "",
      `- Contract: ${escapeTableCell(attribution.contract_address)}`,
      `- Function: ${toDisplay(attribution.function_name)}`,
      `- Call depth: ${toDisplay(attribution.call_depth)}`,
      `- Origin: ${escapeTableCell(attribution.origin_description)}`,
    );
  }

  lines.push(
    "",
    heading(2, "Learn more"),
    "",
    escapeCodeValue(report.learn_more ?? ""),
  );

  lines.push(...renderNestedReports(report));

  return lines;
}

/**
 * Render a stored DiagnosticReport as deterministic Markdown.
 * The same report always produces byte-identical output, which snapshot tests
 * rely on to guard the document shape.
 */
export function renderReportMarkdown(
  report: DiagnosticReport,
  meta: RenderedReportMeta = {},
): string {
  return `${renderReportBody(report, meta).join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

/**
 * Stable content checksum for rendered documents, useful for cache keys and
 * for asserting snapshot stability without committing fixtures.
 */
export function reportMarkdownChecksum(markdown: string): string {
  return createHash("sha256").update(markdown).digest("hex").slice(0, 16);
}
