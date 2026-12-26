"use client";

import { useState, useEffect } from "react";
import type { DiagnosticReport } from "@/lib/types";
import SuggestedFixes from "./SuggestedFixes";
import GlossaryText from "@/components/shared/GlossaryText";
import Skeleton from "@/components/shared/Skeleton";
import { SeverityBadge, getSeverityMeta } from "@/components/shared/SeverityBadge";

const likelihoodRank = new Map([["high", 3], ["medium", 2], ["low", 1]]);
const likelihoodStyle = new Map([["high", "error"], ["medium", "warning"], ["low", "info"]]);

const TECH_DETAILS_PREF_KEY = "errorcard-tech-details-expanded";

interface ErrorCardProps {
  report: DiagnosticReport;
  network?: string;
}

/**
 * Returns the persisted expanded state from localStorage, falling back to
 * `defaultValue` when the key is absent or the read fails (e.g. in SSR).
 */
function readExpandedPref(defaultValue: boolean): boolean {
  try {
    const stored = localStorage.getItem(TECH_DETAILS_PREF_KEY);
    if (stored === null) return defaultValue;
    return stored === "true";
  } catch {
    return defaultValue;
  }
}

function saveExpandedPref(value: boolean): void {
  try {
    localStorage.setItem(TECH_DETAILS_PREF_KEY, String(value));
  } catch {
    // localStorage unavailable — preference simply won't persist
  }
}

export function ErrorCardSkeleton() {
  return (
    <div
      className="animate-pulse rounded-lg border border-slate-800 bg-slate-900/60 p-6"
      aria-hidden="true"
      data-testid="error-card-skeleton"
    >
      <div className="h-6 w-1/3 rounded bg-slate-800" />
      <div className="mt-4 h-4 w-2/3 rounded bg-slate-800" />
      <div className="mt-2 h-4 w-1/2 rounded bg-slate-800" />
      <div className="mt-6 h-24 w-full rounded bg-slate-800/70" />
    </div>
  );
}


export default function ErrorCard({ report }: ErrorCardProps) {
  const meta = getSeverityMeta(report.severity);
  const SeverityIcon = meta.Icon;
  const causes = [...(report.root_causes ?? [])].sort(
    (a, b) =>
      (likelihoodRank.get(b.likelihood.toLowerCase()) ?? 0) -
      (likelihoodRank.get(a.likelihood.toLowerCase()) ?? 0),
  );
  const causeCount = `${causes.length} possible ${causes.length === 1 ? "cause" : "causes"}`;

  // Default to collapsed (newcomer-friendly). Preference is read from
  // localStorage on mount so the initial render matches SSR (collapsed).
  const [techExpanded, setTechExpanded] = useState(false);

  useEffect(() => {
    setTechExpanded(readExpandedPref(false));
  }, []);

  function toggleTechDetails() {
    setTechExpanded((prev) => {
      const next = !prev;
      saveExpandedPref(next);
      return next;
    });
  }

  // --- Export handlers (always include full technical detail) ---

  const handleExportJson = () => {
    const txHash = report.transaction_context?.tx_hash || "diagnostic";
    const filename = `${txHash}-report.json`;
    // Serialize the full report object so technical fields are always present.
    const jsonStr = JSON.stringify(report, null, 2);
    const blob = new Blob([jsonStr], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleExportMarkdown = () => {
    const txHash = report.transaction_context?.tx_hash || "diagnostic";
    const filename = `${txHash}-report.md`;
    let md = `# Diagnostic Report: ${report.error_name}\n\n`;
    md += `- **Category**: ${report.error_category}\n`;
    md += `- **Code**: ${report.error_code}\n`;
    md += `- **Severity**: ${report.severity}\n`;
    if (report.transaction_context?.tx_hash) {
      md += `- **Transaction Hash**: \`${report.transaction_context.tx_hash}\`\n`;
    }
    md += `\n## Summary\n\n${report.summary}\n\n`;
    if (report.detailed_explanation) {
      md += `## Detailed Explanation\n\n${report.detailed_explanation}\n\n`;
    }
    // Root causes — always include the full list (codes + descriptions) so
    // the export is complete regardless of the UI expansion state.
    if (report.root_causes && report.root_causes.length > 0) {
      md += `## Root Causes\n\n`;
      report.root_causes.forEach((rc, i) => {
        md += `${i + 1}. **${rc.likelihood}**: ${rc.description}\n`;
        if ("raw_code" in rc && rc.raw_code) {
          md += `   - Raw code: \`${rc.raw_code}\`\n`;
        }
        if ("host_error" in rc && rc.host_error) {
          md += `   - Host error: \`${rc.host_error}\`\n`;
        }
      });
      md += `\n`;
    }
    if (report.suggested_fixes && report.suggested_fixes.length > 0) {
      md += `## Suggested Fixes\n\n`;
      report.suggested_fixes.forEach((fix, i) => {
        md += `### ${i + 1}. ${fix.description} (${fix.difficulty})\n\n`;
        if (fix.example) {
          md += `\`\`\`rust\n${fix.example}\n\`\`\`\n\n`;
        }
      });
    }
    const blob = new Blob([md], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Derive plain-language causes (description only) and their raw/technical
  // fields. The plain view shows descriptions; the technical panel shows the
  // raw codes and host-error internals.
  const hasTechFields = causes.some(
    (c) =>
      ("raw_code" in c && c.raw_code) ||
      ("host_error" in c && c.host_error),
  );

  return (
    <article className="mx-auto my-6 max-w-3xl overflow-hidden rounded-lg border border-slate-800 bg-slate-900 text-slate-100 shadow-xl">
      {/* ── Header ───────────────────────────────────────────────────── */}
      <header className={`relative border-b p-5 sm:p-6 ${meta.panelClass}`}>
        <span
          aria-hidden="true"
          className={`absolute inset-y-0 left-0 w-1 ${meta.accentClass}`}
        />
        <div className="flex flex-wrap items-start justify-between gap-4 pl-2">
          <div>
            <p
              className={`flex items-center gap-2 text-xs font-bold uppercase tracking-wider ${meta.colorClass}`}
            >
              <SeverityIcon className="w-4 h-4" />
              <span>
                {report.severity} severity · {report.error_category}
              </span>
            </p>
            <h2 className="mt-2 text-2xl font-bold text-slate-50">
              {report.error_name}
            </h2>
            <p className="mt-1 font-mono text-xs text-slate-400">
              Error code {report.error_code}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SeverityBadge severity={report.severity} showIcon={false} />
            <button
              type="button"
              onClick={handleExportJson}
              className="inline-flex items-center gap-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-600 px-2.5 py-1 text-xs font-medium transition-colors"
              title="Download diagnostic report as JSON (includes all technical detail)"
            >
              Export JSON
            </button>
            <button
              type="button"
              onClick={handleExportMarkdown}
              className="inline-flex items-center gap-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-600 px-2.5 py-1 text-xs font-medium transition-colors"
              title="Download diagnostic report as Markdown (includes all technical detail)"
            >
              Export MD
            </button>
          </div>
        </div>
        <p className="mt-5 pl-2 text-base leading-relaxed text-slate-100">
          <GlossaryText text={report.summary} />
        </p>
      </header>

      {/* ── Body ─────────────────────────────────────────────────────── */}
      <div className="space-y-7 p-5 sm:p-6">
        {/* What happened */}
        <section aria-labelledby="error-explanation-heading">
          <h3
            id="error-explanation-heading"
            className="text-xs font-bold uppercase tracking-wider text-slate-500"
          >
            What happened
          </h3>
          <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-slate-300">
            <GlossaryText text={report.detailed_explanation} />
          </p>
        </section>

        {/* Root causes — plain view */}
        <section aria-labelledby="root-causes-heading">
          <details className="group rounded border border-slate-800 bg-slate-950/60">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 [&::-webkit-details-marker]:hidden">
              <span>
                <span
                  id="root-causes-heading"
                  className="block text-sm font-semibold text-slate-100"
                >
                  Root causes
                </span>
                <span className="mt-1 block text-xs text-slate-500">
                  {causeCount}
                </span>
              </span>
              <span
                aria-hidden="true"
                className="text-slate-400 transition-transform group-open:rotate-180"
              >
                ⌄
              </span>
            </summary>
            <div className="border-t border-slate-800 px-4 py-4">
              {causes.length ? (
                <ol className="space-y-4" aria-label={causeCount}>
                  {causes.map((cause, index) => (
                    <li
                      key={`${cause.description}-${index}`}
                      className="flex gap-3"
                    >
                      <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-amber-950 text-xs font-semibold text-amber-300">
                        {index + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        {/* Plain-language description — always visible */}
                        <p className="text-sm leading-relaxed text-slate-200">
                          <GlossaryText text={cause.description} />
                        </p>
                        <SeverityBadge
                          severity={
                            likelihoodStyle.get(
                              cause.likelihood.toLowerCase(),
                            ) ?? "info"
                          }
                          label={`${cause.likelihood} likelihood`}
                          className="mt-1"
                          showIcon={false}
                        />

                        {/* Technical detail — shown only when expanded */}
                        {techExpanded &&
                          (("raw_code" in cause && cause.raw_code) ||
                            ("host_error" in cause && cause.host_error)) && (
                            <dl className="mt-3 space-y-1 rounded border border-slate-700 bg-slate-900 p-3">
                              {"raw_code" in cause && cause.raw_code && (
                                <div className="flex gap-2">
                                  <dt className="shrink-0 font-mono text-xs text-slate-500">
                                    raw code
                                  </dt>
                                  <dd className="font-mono text-xs text-slate-300 break-all">
                                    {cause.raw_code as string}
                                  </dd>
                                </div>
                              )}
                              {"host_error" in cause && cause.host_error && (
                                <div className="flex gap-2">
                                  <dt className="shrink-0 font-mono text-xs text-slate-500">
                                    host error
                                  </dt>
                                  <dd className="font-mono text-xs text-slate-300 break-all">
                                    {cause.host_error as string}
                                  </dd>
                                </div>
                              )}
                            </dl>
                          )}
                      </div>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-sm text-slate-500">
                  No root causes are documented for this error.
                </p>
              )}
            </div>
          </details>
        </section>

        {/* Technical details toggle — only shown when any cause has raw fields */}
        {hasTechFields && (
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={toggleTechDetails}
              aria-expanded={techExpanded}
              aria-controls="tech-details-region"
              className="inline-flex items-center gap-2 rounded border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-400 transition-colors hover:border-slate-500 hover:text-slate-200 focus:outline-none focus:ring-2 focus:ring-slate-500"
            >
              <span aria-hidden="true">{techExpanded ? "−" : "+"}</span>
              {techExpanded ? "Hide technical details" : "Show technical details"}
            </button>
            <span className="text-xs text-slate-600">
              Raw codes, host error internals
            </span>
          </div>
        )}

        {/* Suggested fixes */}
        <SuggestedFixes fixes={report.suggested_fixes ?? []} />
      </div>
    </article>
  );
}

/**
 * Placeholder mirroring the report card layout (severity header, summary,
 * explanation, collapsed root-cause list) so the page keeps its height while
 * the diagnosis is still loading.
 */
export function ErrorCardSkeleton() {
  return (
    <article
      className="mx-auto my-6 max-w-3xl overflow-hidden rounded-lg border border-slate-800 bg-slate-900 text-slate-100 shadow-xl"
      aria-busy="true"
    >
      <header className="relative border-b border-slate-800 bg-slate-950/60 p-5 sm:p-6">
        <span aria-hidden="true" className="absolute inset-y-0 left-0 w-1 bg-slate-700" />
        <div className="pl-2">
          <Skeleton tone="dark" className="h-4 w-40" />
          <Skeleton tone="dark" className="mt-3 h-7 w-64" />
          <Skeleton tone="dark" className="mt-2 h-4 w-28" />
          <Skeleton tone="dark" className="mt-5 h-5 w-full" />
          <Skeleton tone="dark" className="mt-2 h-5 w-3/4" />
        </div>
      </header>
      <div className="space-y-7 p-5 sm:p-6">
        <Skeleton tone="dark" className="h-4 w-24" />
        <Skeleton tone="dark" className="h-4 w-full" />
        <Skeleton tone="dark" className="h-4 w-5/6" />
        <Skeleton tone="dark" className="h-16 w-full rounded border border-slate-800" />
      </div>
    </article>
  );
}
