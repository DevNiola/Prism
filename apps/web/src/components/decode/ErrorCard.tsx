"use client";

import { useEffect, useState } from "react";
import type { DiagnosticReport } from "@/lib/types";

const TECHNICAL_DETAILS_PREFERENCE_KEY =
  "prism-error-card-technical-details-expanded";

interface ErrorCardProps {
  report: DiagnosticReport;
}

export default function ErrorCard({ report }: ErrorCardProps) {
  const [technicalDetailsExpanded, setTechnicalDetailsExpanded] =
    useState(false);
  const [actionMessage, setActionMessage] = useState("");

  useEffect(() => {
    try {
      setTechnicalDetailsExpanded(
        window.localStorage.getItem(TECHNICAL_DETAILS_PREFERENCE_KEY) === "true"
      );
    } catch {
      setActionMessage("Unable to load your technical details preference.");
    }
  }, []);

  function toggleTechnicalDetails() {
    const expanded = !technicalDetailsExpanded;
    setTechnicalDetailsExpanded(expanded);

    try {
      window.localStorage.setItem(
        TECHNICAL_DETAILS_PREFERENCE_KEY,
        String(expanded)
      );
    } catch {
      setActionMessage("Unable to save your technical details preference.");
    }
  }

  async function copyReport() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setActionMessage("Diagnostic report copied.");
    } catch {
      setActionMessage("Unable to copy the diagnostic report.");
    }
  }

  const getSeverityStyles = (severity: string) => {
    switch (severity.toLowerCase()) {
      case "fatal":
        return "bg-red-950/40 border-red-900/50 text-red-400";
      case "error":
        return "bg-red-950/40 border-red-900/50 text-red-400";
      case "warning":
        return "bg-amber-950/40 border-amber-900/50 text-amber-400";
      case "info":
        return "bg-blue-950/40 border-blue-900/50 text-blue-400";
      default:
        return "bg-slate-950/40 border-slate-900/50 text-slate-400";
    }
  };

  return (
    <div className="error-card card-interactive bg-slate-900 border border-slate-800 rounded-xl p-6 shadow-xl max-w-3xl mx-auto my-6 text-slate-100">
      <div className="flex items-start justify-between gap-4 mb-4">
        <div>
          <span className="text-xs font-bold text-violet-400 uppercase tracking-wider">
            Category: {report.error_category}
          </span>
          <h3 className="text-xl font-bold text-slate-100 flex items-center gap-2 mt-1">
            {report.error_name}
          </h3>
        </div>
        <div className="flex flex-col items-end gap-2">
          <span
            className={`text-xs px-2.5 py-1 rounded border font-medium ${getSeverityStyles(report.severity)}`}
          >
            {report.severity.toUpperCase()}
          </span>
          <div className="error-card-actions flex gap-2">
            <button
              type="button"
              onClick={copyReport}
              className="text-xs px-2.5 py-1 rounded border border-slate-700 text-slate-300 hover:bg-slate-800"
            >
              Copy report
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="text-xs px-2.5 py-1 rounded border border-slate-700 text-slate-300 hover:bg-slate-800"
            >
              Print / Export
            </button>
          </div>
        </div>
      </div>

      <div className="bg-slate-950 rounded-lg p-4 border border-slate-800 mb-6">
        <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
          Summary
        </h4>
        <p className="text-slate-300 text-sm">{report.summary}</p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-6 border-t border-slate-800 pt-6">
        <div>
          <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-3">
            Common Causes
          </h4>
          {report.root_causes && report.root_causes.length > 0 ? (
            <ul className="space-y-3">
              {report.root_causes.map((cause, i) => (
                <li
                  key={i}
                  className="text-sm text-slate-300 flex items-start gap-2"
                >
                  <span className="text-red-400 mt-1">•</span>
                  <div>
                    <p>{cause.description}</p>
                    <span className="text-[10px] text-slate-500 uppercase tracking-wider font-mono">
                      Likelihood: {cause.likelihood}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500 italic">
              No common causes documented.
            </p>
          )}
        </div>

        <div>
          <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-3">
            Suggested Fixes
          </h4>
          {report.suggested_fixes && report.suggested_fixes.length > 0 ? (
            <ul className="space-y-3">
              {report.suggested_fixes.map((fix, i) => (
                <li
                  key={i}
                  className="text-sm text-slate-300 flex items-start gap-2"
                >
                  <span className="text-emerald-400 mt-1">✓</span>
                  <div>
                    <p>{fix.description}</p>
                    <div className="flex gap-2 mt-1">
                      <span className="text-[10px] text-slate-500 uppercase tracking-wider font-mono">
                        Difficulty: {fix.difficulty}
                      </span>
                      {fix.requires_upgrade && (
                        <span className="text-[10px] text-amber-500 uppercase tracking-wider font-mono">
                          Requires Upgrade
                        </span>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500 italic">
              No suggested fixes documented.
            </p>
          )}
        </div>
      </div>

      <div className="mt-6 border-t border-slate-800 pt-4">
        <button
          type="button"
          aria-expanded={technicalDetailsExpanded}
          aria-controls="error-card-technical-details"
          onClick={toggleTechnicalDetails}
          className="error-card-technical-toggle flex w-full items-center justify-between text-left text-sm font-semibold text-slate-300 hover:text-slate-100"
        >
          <span>Technical details</span>
          <span aria-hidden="true">
            {technicalDetailsExpanded ? "−" : "+"}
          </span>
        </button>
        <div
          id="error-card-technical-details"
          hidden={!technicalDetailsExpanded}
          className="error-card-technical-content mt-4 space-y-4"
        >
          <div>
            <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
              Error code
            </h4>
            <p className="font-mono text-sm text-slate-300">
              {report.error_category} code {report.error_code}
            </p>
          </div>
          <div>
            <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
              Detailed explanation
            </h4>
            <p className="text-slate-400 text-sm leading-relaxed whitespace-pre-line">
              {report.detailed_explanation}
            </p>
          </div>
          <div>
            <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
              Raw diagnostic payload
            </h4>
            <pre className="overflow-x-auto rounded-lg bg-slate-950 p-4 text-xs text-slate-300 whitespace-pre-wrap break-words">
              {JSON.stringify(report, null, 2)}
            </pre>
          </div>
        </div>
        <p className="sr-only" aria-live="polite">
          {actionMessage}
        </p>
      </div>
    </div>
  );
}
