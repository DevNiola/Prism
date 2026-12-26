import { describe, it, expect } from "vitest";
import {
  renderReportMarkdown,
  reportMarkdownChecksum,
  escapeTableCell,
} from "../reports/markdown";
import { mapReportJobState } from "../reports/job-state";
import { markdownToHtmlDocument } from "../reports/pdf";
import type { DiagnosticReport } from "../reports/types";

// ---------------------------------------------------------------------------
// Fixture transaction — mirrors the stored DiagnosticReport shape produced by
// grat-core (crates/core/src/types/report.rs) for a failed testnet transfer.
// ---------------------------------------------------------------------------
const fixtureReport: DiagnosticReport = {
  error_category: "contract",
  error_code: 8,
  error_name: "InvalidAction",
  summary: "The invoked contract rejected the transfer with InvalidAction.",
  detailed_explanation:
    "The host function returned Error(InvalidAction) after auth verification failed.",
  severity: "error",
  root_causes: [
    { description: "Signature missing for sender account", likelihood: "high" },
  ],
  suggested_fixes: [
    {
      description: "Re-submit with the required soroban authorization entry",
      difficulty: "easy",
      requires_upgrade: false,
    },
  ],
  auth_entries: [
    { auth_type: "soroban_authorization_entry", address: "GA…SOURCE", contract_id: "CB…TOKEN" },
  ],
  auth_signatures: ["ed25519:SIG1"],
  transaction_context: {
    tx_hash: "d5c3b2a1a6f5e4d3c2".repeat(3),
    ledger_sequence: 51000,
    function_name: "transfer",
    resources: {
      cpu_instructions_used: 1_000_000,
      cpu_instructions_limit: 10_000_000,
      memory_bytes_used: 2_097_152,
      memory_bytes_limit: 4_194_304,
      read_bytes: 1_024,
      read_bytes_limit: 20_000,
      write_bytes: 512,
      write_bytes_limit: 10_000,
    },
  },
  protocol_version: 22,
  learn_more: "https://developers.stellar.org/",
};

describe("renderReportMarkdown — determinism", () => {
  it("matches the committed fixture snapshot checksum", () => {
    const markdown = renderReportMarkdown(fixtureReport, {
      txHash: "txhash-1",
      network: "testnet",
    });

    expect(reportMarkdownChecksum(markdown)).toBe("3a2c5e737fa6b6a4");
  });

  it("produces byte-identical output for identical reports", () => {
    const first = renderReportMarkdown(fixtureReport, {
      txHash: "txhash-1",
      network: "testnet",
    });
    const second = renderReportMarkdown(structuredClone(fixtureReport), {
      txHash: "txhash-1",
      network: "testnet",
    });

    expect(second).toBe(first);
    expect(reportMarkdownChecksum(first)).toBe(reportMarkdownChecksum(second));
  });

  it("emits stable section anchors snapshot tests can pin", () => {
    const markdown = renderReportMarkdown(fixtureReport, {
      txHash: "txhash-1",
      network: "testnet",
    });

    expect(markdown).toContain("# Prism diagnostic report");
    expect(markdown).toContain("## Summary");
    expect(markdown).toContain("## Detailed explanation");
    expect(markdown).toContain("## Root causes");
    expect(markdown).toContain("## Suggested fixes");
    expect(markdown).toContain("## Resource profile");
    expect(markdown).toContain("## Authorization entries");
    expect(markdown).toContain("## Learn more");
    // Metadata and auth/resource sections must be rendered, not dropped.
    expect(markdown).toContain("InvalidAction");
    expect(markdown).toContain("soroban_authorization_entry");
    expect(markdown).toContain("CPU instructions");
    expect(markdown).toContain("10.00%");
  });

  it("never embeds wall-clock timestamps", () => {
    const markdown = renderReportMarkdown(fixtureReport, {});
    expect(markdown).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  });

  it("renders nested operation reports recursively", () => {
    const report: DiagnosticReport = {
      ...fixtureReport,
      nested_reports: [
        {
          error_category: "host",
          error_code: 50,
          error_name: "InternalError",
          summary: "nested failure",
          detailed_explanation: "nested detail",
        },
      ],
    };

    const markdown = renderReportMarkdown(report, {});
    expect(markdown).toContain("## Nested operation failures");
    expect(markdown).toContain("### Operation 1");
    expect(markdown).toContain("nested failure");
  });
});

describe("renderReportMarkdown — untrusted value handling", () => {
  it("cannot break out of markdown tables with pipe characters", () => {
    const report: DiagnosticReport = {
      ...fixtureReport,
      error_category: "contract | injected | header",
      root_causes: [
        { description: "cause | sneaky | row", likelihood: "high" },
      ],
    };

    const markdown = renderReportMarkdown(report, {});
    expect(markdown).toContain("contract \\| injected \\| header");
    expect(markdown).toContain("cause \\| sneaky \\| row");
    // The escaped pipe cannot add a new table row.
    expect(markdown).not.toMatch(/cause \| sneaky \| row/);
  });

  it("strips control characters and bidi overrides from rendered text", () => {
    const report: DiagnosticReport = {
      ...fixtureReport,
      summary: "clean\u0000text\u202Ereversed",
      learn_more: "https://example.com/\u200Bhidden",
    };

    const markdown = renderReportMarkdown(report, {});
    expect(markdown).not.toContain("\u0000");
    expect(markdown).not.toContain("\u202E");
    expect(markdown).not.toContain("\u200B");
  });

  it("caps unbounded string fields", () => {
    const report: DiagnosticReport = {
      ...fixtureReport,
      summary: "x".repeat(5_000),
    };

    const markdown = renderReportMarkdown(report, {});
    expect(markdown).toContain("…[truncated]");
    expect(markdown.length).toBeLessThan(20_000);
  });
});

describe("escapeTableCell", () => {
  it("escapes pipes, backticks, and newlines", () => {
    expect(escapeTableCell("a|b`c\nd")).toBe("a\\|b\\`c d");
  });

  it("returns an empty string for non-string input", () => {
    expect(escapeTableCell(undefined)).toBe("");
    expect(escapeTableCell(42 as unknown)).toBe("");
  });
});

describe("markdownToHtmlDocument", () => {
  it("escapes HTML so report content cannot inject markup", () => {
    const html = markdownToHtmlDocument("<script>alert(1)</script>");
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain("&lt;script&gt;");
  });
});

describe("mapReportJobState", () => {
  it("maps BullMQ states onto the public PDF job lifecycle", () => {
    expect(mapReportJobState("waiting")).toBe("queued");
    expect(mapReportJobState("delayed")).toBe("queued");
    expect(mapReportJobState("paused")).toBe("queued");
    expect(mapReportJobState("waiting-children")).toBe("queued");
    expect(mapReportJobState("active")).toBe("running");
    expect(mapReportJobState("completed")).toBe("done");
    expect(mapReportJobState("failed")).toBe("failed");
    expect(() => mapReportJobState("unknown")).toThrow("Unknown report job state");
  });
});
