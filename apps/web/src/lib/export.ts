import type { DiagnosticReport } from "@/lib/types";

export interface ExportMeta {
  network: string;
  txHash?: string;
  prismVersion?: string;
}

/**
 * Serialises a DiagnosticReport to the canonical JSON structure that matches
 * the Prism CLI's JSON output.
 */
export function toJSON(report: DiagnosticReport, meta: ExportMeta): string {
  const payload = {
    prism_version: meta.prismVersion ?? "0.1.0",
    exported_at: new Date().toISOString(),
    network: meta.network,
    tx_hash: meta.txHash ?? report.transaction_context?.tx_hash ?? null,
    error_category: report.error_category,
    error_code: report.error_code,
    error_name: report.error_name,
    severity: report.severity,
    summary: report.summary,
    detailed_explanation: report.detailed_explanation,
    root_causes: report.root_causes.map((c) => ({
      description: c.description,
      likelihood: c.likelihood,
    })),
    suggested_fixes: report.suggested_fixes.map((f) => ({
      description: f.description,
      difficulty: f.difficulty,
      requires_upgrade: f.requires_upgrade,
      ...(f.example !== undefined ? { example: f.example } : {}),
    })),
    transaction_context: report.transaction_context ?? null,
    contract_error: report.contract_error ?? null,
  };

  return JSON.stringify(payload, null, 2);
}

/**
 * Renders a DiagnosticReport as a Markdown string with well-defined sections
 * that render correctly on GitHub.
 */
export function toMarkdown(report: DiagnosticReport, meta: ExportMeta): string {
  const txHash = meta.txHash ?? report.transaction_context?.tx_hash ?? "N/A";
  const exported = new Date().toISOString();
  const version = meta.prismVersion ?? "0.1.0";

  const lines: string[] = [];

  // Title
  lines.push("# Prism Diagnostic Report");
  lines.push("");
  lines.push(
    `**Network:** ${meta.network} | **TX Hash:** \`${txHash}\` | **Exported:** ${exported} | **Version:** ${version}`,
  );
  lines.push("");
  lines.push("---");
  lines.push("");

  // Error Summary
  lines.push("## Error Summary");
  lines.push("");
  lines.push(`| Field | Value |`);
  lines.push(`|---|---|`);
  lines.push(`| **Category** | ${report.error_category} |`);
  lines.push(`| **Error Name** | ${report.error_name} |`);
  lines.push(`| **Error Code** | \`${report.error_code}\` |`);
  lines.push(`| **Severity** | ${report.severity.toUpperCase()} |`);
  lines.push("");
  lines.push(`**Summary:** ${report.summary}`);
  lines.push("");
  lines.push(report.detailed_explanation);
  lines.push("");

  // Root Cause Analysis
  lines.push("## Root Cause Analysis");
  lines.push("");
  if (report.root_causes && report.root_causes.length > 0) {
    report.root_causes.forEach((cause, i) => {
      lines.push(`${i + 1}. **${cause.description}**`);
      lines.push(`   - Likelihood: \`${cause.likelihood}\``);
    });
  } else {
    lines.push("_No root causes documented._");
  }
  lines.push("");

  // Suggested Fixes
  lines.push("## Suggested Fixes");
  lines.push("");
  if (report.suggested_fixes && report.suggested_fixes.length > 0) {
    report.suggested_fixes.forEach((fix, i) => {
      lines.push(`${i + 1}. **${fix.description}**`);
      lines.push(`   - Difficulty: \`${fix.difficulty}\``);
      if (fix.requires_upgrade) {
        lines.push(`   - ⚠️ Requires upgrade`);
      }
      if (fix.example) {
        lines.push("");
        lines.push("   ```");
        lines.push(`   ${fix.example}`);
        lines.push("   ```");
      }
    });
  } else {
    lines.push("_No suggested fixes documented._");
  }
  lines.push("");

  // Transaction Context (optional)
  if (report.transaction_context) {
    const ctx = report.transaction_context;
    lines.push("## Transaction Context");
    lines.push("");
    lines.push(`| Field | Value |`);
    lines.push(`|---|---|`);
    lines.push(`| **TX Hash** | \`${ctx.tx_hash}\` |`);
    lines.push(`| **Ledger Sequence** | ${ctx.ledger_sequence} |`);
    if (ctx.function_name) {
      lines.push(`| **Function** | \`${ctx.function_name}\` |`);
    }
    if (ctx.return_value) {
      lines.push(`| **Return Value** | \`${ctx.return_value}\` |`);
    }
    lines.push(`| **Total Fee** | ${ctx.fee.total_charged_fee} stroops |`);
    lines.push(
      `| **CPU Instructions** | ${ctx.resources.cpu_instructions_used} / ${ctx.resources.cpu_instructions_limit} |`,
    );
    lines.push(
      `| **Memory** | ${ctx.resources.memory_bytes_used} / ${ctx.resources.memory_bytes_limit} bytes |`,
    );
    if (ctx.arguments && ctx.arguments.length > 0) {
      lines.push("");
      lines.push("**Arguments:**");
      lines.push("");
      lines.push("```json");
      lines.push(JSON.stringify(ctx.arguments, null, 2));
      lines.push("```");
    }
    lines.push("");
  }

  // Contract Error Detail (optional)
  if (report.contract_error) {
    const ce = report.contract_error;
    lines.push("## Contract Error Detail");
    lines.push("");
    lines.push(`| Field | Value |`);
    lines.push(`|---|---|`);
    lines.push(`| **Contract ID** | \`${ce.contract_id}\` |`);
    lines.push(`| **Error Code** | \`${ce.error_code}\` |`);
    if (ce.error_name) {
      lines.push(`| **Error Name** | ${ce.error_name} |`);
    }
    if (ce.doc_comment) {
      lines.push("");
      lines.push(`> ${ce.doc_comment}`);
    }
    lines.push("");
  }

  lines.push("---");
  lines.push("");
  lines.push(
    `_Generated by [Prism](https://github.com/your-org/Prism) v${version}_`,
  );

  return lines.join("\n");
}

/**
 * Triggers the browser's native print dialog, which also supports Save as PDF.
 */
export function triggerPrint(): void {
  window.print();
}

/**
 * Creates a Blob from the given content and triggers a file download.
 */
export function downloadFile(
  filename: string,
  content: string,
  mimeType: string,
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
