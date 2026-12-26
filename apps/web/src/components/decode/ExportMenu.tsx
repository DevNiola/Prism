"use client";

import { useState, useEffect, useRef } from "react";
import type { DiagnosticReport } from "@/lib/types";
import { toJSON, toMarkdown, triggerPrint, downloadFile } from "@/lib/export";

interface ExportMenuProps {
  report: DiagnosticReport;
  network?: string;
  txHash?: string;
}

export default function ExportMenu({
  report,
  network = "testnet",
  txHash,
}: ExportMenuProps) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close on click outside
  useEffect(() => {
    if (!open) return;

    function handleClickOutside(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [open]);

  // Close on Escape key
  useEffect(() => {
    if (!open) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  const resolvedTxHash =
    txHash ?? report.transaction_context?.tx_hash ?? undefined;

  const filenameBase = resolvedTxHash
    ? `prism-report-${resolvedTxHash.slice(0, 12)}`
    : `prism-report-${Date.now()}`;

  const meta = { network, txHash: resolvedTxHash };

  function handleExportJSON() {
    const content = toJSON(report, meta);
    downloadFile(`${filenameBase}.json`, content, "application/json");
    setOpen(false);
  }

  function handleExportMarkdown() {
    const content = toMarkdown(report, meta);
    downloadFile(`${filenameBase}.md`, content, "text/markdown");
    setOpen(false);
  }

  function handlePrint() {
    setOpen(false);
    // Small delay so the dropdown closes before the print dialog opens
    setTimeout(triggerPrint, 100);
  }

  return (
    <div className="relative" ref={menuRef} data-no-print>
      <button
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="true"
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-violet-700/60 bg-violet-950/40 text-violet-300 text-xs font-semibold hover:bg-violet-900/50 hover:border-violet-600 focus:outline-none focus:ring-2 focus:ring-violet-500/50 transition-all"
      >
        <span>⬇</span>
        <span>Export</span>
        <span
          className={`ml-0.5 transition-transform duration-150 ${open ? "rotate-180" : ""}`}
        >
          ▾
        </span>
      </button>

      {open && (
        <div className="absolute right-0 mt-1.5 w-44 rounded-xl border border-slate-700 bg-slate-900 shadow-2xl z-50 overflow-hidden animate-in fade-in slide-in-from-top-1 duration-150">
          <ul role="menu" className="py-1">
            <li role="none">
              <button
                role="menuitem"
                onClick={handleExportJSON}
                className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-slate-200 hover:bg-slate-800 hover:text-violet-300 transition-colors text-left"
              >
                <span>📄</span>
                <span>JSON</span>
              </button>
            </li>
            <li role="none">
              <button
                role="menuitem"
                onClick={handleExportMarkdown}
                className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-slate-200 hover:bg-slate-800 hover:text-violet-300 transition-colors text-left"
              >
                <span>📝</span>
                <span>Markdown</span>
              </button>
            </li>
            <li role="none">
              <div className="border-t border-slate-800 mx-3 my-1" />
            </li>
            <li role="none">
              <button
                role="menuitem"
                onClick={handlePrint}
                className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-slate-200 hover:bg-slate-800 hover:text-violet-300 transition-colors text-left"
              >
                <span>🖨</span>
                <span>Print / PDF</span>
              </button>
            </li>
          </ul>
        </div>
      )}
    </div>
  );
}
