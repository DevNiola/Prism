"use client";

import { useEffect, useCallback } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useSessionStore, type HistoryEntry } from "@/store/session";
import { useComparisonStore } from "@/store/comparison";

function truncateHash(hash: string, chars = 6): string {
  if (hash.length <= chars * 2 + 3) return hash;
  return `${hash.slice(0, chars)}...${hash.slice(-chars)}`;
}

function getSeverityColor(severity: string): string {
  switch (severity.toLowerCase()) {
    case "fatal":
    case "error":
      return "text-red-400";
    case "warning":
      return "text-amber-400";
    case "info":
      return "text-blue-400";
    default:
      return "text-slate-400";
  }
}

function cpuPct(entry: HistoryEntry): number | null {
  const ctx = entry.report.transaction_context;
  if (!ctx) return null;
  const { cpu_instructions_used, cpu_instructions_limit } = ctx.resources;
  if (cpu_instructions_limit === 0) return null;
  return (cpu_instructions_used / cpu_instructions_limit) * 100;
}

function memPct(entry: HistoryEntry): number | null {
  const ctx = entry.report.transaction_context;
  if (!ctx) return null;
  const { memory_bytes_used, memory_bytes_limit } = ctx.resources;
  if (memory_bytes_limit === 0) return null;
  return (memory_bytes_used / memory_bytes_limit) * 100;
}

interface DiffField {
  label: string;
  leftVal: string;
  rightVal: string;
  differs: boolean;
}

function buildDiff(left: HistoryEntry, right: HistoryEntry): DiffField[] {
  const lCpu = cpuPct(left);
  const rCpu = cpuPct(right);
  const lMem = memPct(left);
  const rMem = memPct(right);

  return [
    {
      label: "Error Name",
      leftVal: left.report.error_name,
      rightVal: right.report.error_name,
      differs: left.report.error_name !== right.report.error_name,
    },
    {
      label: "Error Code",
      leftVal: String(left.report.error_code),
      rightVal: String(right.report.error_code),
      differs: left.report.error_code !== right.report.error_code,
    },
    {
      label: "Severity",
      leftVal: left.report.severity,
      rightVal: right.report.severity,
      differs: left.report.severity !== right.report.severity,
    },
    {
      label: "Category",
      leftVal: left.report.error_category,
      rightVal: right.report.error_category,
      differs: left.report.error_category !== right.report.error_category,
    },
    ...(lCpu !== null || rCpu !== null
      ? [
          {
            label: "CPU Usage",
            leftVal: lCpu !== null ? `${lCpu.toFixed(1)}%` : "N/A",
            rightVal: rCpu !== null ? `${rCpu.toFixed(1)}%` : "N/A",
            differs:
              lCpu !== null && rCpu !== null
                ? Math.abs(lCpu - rCpu) > 1
                : false,
          },
        ]
      : []),
    ...(lMem !== null || rMem !== null
      ? [
          {
            label: "Memory Usage",
            leftVal: lMem !== null ? `${lMem.toFixed(1)}%` : "N/A",
            rightVal: rMem !== null ? `${rMem.toFixed(1)}%` : "N/A",
            differs:
              lMem !== null && rMem !== null
                ? Math.abs(lMem - rMem) > 1
                : false,
          },
        ]
      : []),
  ];
}

interface SlotProps {
  label: string;
  selected: HistoryEntry | null;
  history: HistoryEntry[];
  onSelect: (id: string | null) => void;
  diffFields: DiffField[];
  side: "left" | "right";
}

function PairSlot({ label, selected, history, onSelect, diffFields, side }: SlotProps) {
  const differingLabels = new Set(
    diffFields.filter((d) => d.differs).map((d) => d.label)
  );

  function fieldVal(fieldLabel: string): string {
    const f = diffFields.find((d) => d.label === fieldLabel);
    if (!f) return "";
    return side === "left" ? f.leftVal : f.rightVal;
  }

  return (
    <div className="flex flex-col gap-4">
      <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
        {label}
      </span>

      <select
        value={selected?.id ?? ""}
        onChange={(e) => onSelect(e.target.value || null)}
        className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-slate-200 text-sm focus:outline-none focus:border-violet-500 transition-colors"
      >
        <option value="">— Select transaction —</option>
        {history.map((entry) => (
          <option key={entry.id} value={entry.id}>
            {truncateHash(entry.txHash)} · {entry.errorName}
          </option>
        ))}
      </select>

      {selected ? (
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
          {/* Error identity */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs text-slate-500 uppercase tracking-wider font-semibold">
                Error
              </span>
              {differingLabels.has("Error Name") && (
                <span className="text-[10px] bg-amber-900/40 border border-amber-700/50 text-amber-300 px-1.5 py-0.5 rounded font-mono">
                  DIFFERS
                </span>
              )}
            </div>
            <p className="text-slate-100 font-semibold">{selected.report.error_name}</p>
            <p className="text-slate-500 text-xs font-mono mt-0.5">
              Code {selected.report.error_code} · {selected.report.error_category}
            </p>
          </div>

          {/* Severity */}
          <div className="flex items-center justify-between">
            <span className="text-xs text-slate-500 uppercase tracking-wider font-semibold">
              Severity
            </span>
            <div className="flex items-center gap-2">
              {differingLabels.has("Severity") && (
                <span className="text-[10px] bg-amber-900/40 border border-amber-700/50 text-amber-300 px-1.5 py-0.5 rounded font-mono">
                  DIFFERS
                </span>
              )}
              <span className={`text-sm font-bold uppercase ${getSeverityColor(selected.report.severity)}`}>
                {selected.report.severity}
              </span>
            </div>
          </div>

          {/* Resource usage */}
          {selected.report.transaction_context && (() => {
            const cpu = cpuPct(selected);
            const mem = memPct(selected);
            return (
              <div>
                <span className="text-xs text-slate-500 uppercase tracking-wider font-semibold block mb-2">
                  Resources
                </span>
                <div className="space-y-2">
                  {cpu !== null && (
                    <div>
                      <div className="flex justify-between text-xs text-slate-400 mb-1">
                        <span className="flex items-center gap-1">
                          CPU
                          {differingLabels.has("CPU Usage") && (
                            <span className="text-[10px] bg-amber-900/40 border border-amber-700/50 text-amber-300 px-1 rounded font-mono ml-1">
                              DIFFERS
                            </span>
                          )}
                        </span>
                        <span>{fieldVal("CPU Usage")}</span>
                      </div>
                      <div className="w-full h-2 rounded bg-slate-800">
                        <div
                          className={`h-2 rounded ${cpu > 90 ? "bg-red-500" : cpu > 70 ? "bg-amber-400" : "bg-emerald-500"}`}
                          style={{ width: `${Math.min(cpu, 100)}%` }}
                        />
                      </div>
                    </div>
                  )}
                  {mem !== null && (
                    <div>
                      <div className="flex justify-between text-xs text-slate-400 mb-1">
                        <span className="flex items-center gap-1">
                          Memory
                          {differingLabels.has("Memory Usage") && (
                            <span className="text-[10px] bg-amber-900/40 border border-amber-700/50 text-amber-300 px-1 rounded font-mono ml-1">
                              DIFFERS
                            </span>
                          )}
                        </span>
                        <span>{fieldVal("Memory Usage")}</span>
                      </div>
                      <div className="w-full h-2 rounded bg-slate-800">
                        <div
                          className={`h-2 rounded ${mem > 90 ? "bg-red-500" : mem > 70 ? "bg-amber-400" : "bg-emerald-500"}`}
                          style={{ width: `${Math.min(mem, 100)}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Summary */}
          <div>
            <span className="text-xs text-slate-500 uppercase tracking-wider font-semibold block mb-1">
              Summary
            </span>
            <p className="text-slate-400 text-sm leading-relaxed">{selected.report.summary}</p>
          </div>

          {/* Counts */}
          <div className="flex justify-between text-xs text-slate-500 border-t border-slate-800 pt-3">
            <span>Root causes: {selected.report.root_causes?.length ?? 0}</span>
            <span>Fixes: {selected.report.suggested_fixes?.length ?? 0}</span>
          </div>
        </div>
      ) : (
        <div className="bg-slate-900/40 border border-dashed border-slate-700 rounded-xl p-8 flex flex-col items-center justify-center gap-2 text-slate-600">
          <span className="text-2xl">⬡</span>
          <p className="text-sm">Select a transaction above</p>
        </div>
      )}
    </div>
  );
}

export default function ComparisonView() {
  const { history } = useSessionStore();
  const { leftId, rightId, setLeft, setRight, swap } = useComparisonStore();
  const router = useRouter();
  const searchParams = useSearchParams();

  // Restore pair from deep link on mount
  useEffect(() => {
    const leftHash = searchParams.get("left");
    const rightHash = searchParams.get("right");
    if (leftHash) {
      const entry = history.find((h) => h.txHash === leftHash);
      if (entry) setLeft(entry.id);
    }
    if (rightHash) {
      const entry = history.find((h) => h.txHash === rightHash);
      if (entry) setRight(entry.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const leftEntry = history.find((h) => h.id === leftId) ?? null;
  const rightEntry = history.find((h) => h.id === rightId) ?? null;

  const diffFields: DiffField[] =
    leftEntry && rightEntry ? buildDiff(leftEntry, rightEntry) : [];

  const diffCount = diffFields.filter((d) => d.differs).length;

  const copyDeepLink = useCallback(() => {
    const params = new URLSearchParams();
    if (leftEntry) params.set("left", leftEntry.txHash);
    if (rightEntry) params.set("right", rightEntry.txHash);
    const path = `${window.location.pathname}?${params.toString()}`;
    router.replace(path, { scroll: false });
    navigator.clipboard.writeText(window.location.origin + path).catch(() => {});
  }, [leftEntry, rightEntry, router]);

  return (
    <div className="bg-slate-950 text-slate-100 min-h-screen p-6 md:p-10">
      <div className="max-w-6xl mx-auto">
        {/* Header row */}
        <div className="flex flex-wrap items-center justify-between gap-4 mb-8">
          <div>
            <h1 className="text-2xl font-extrabold tracking-tight">
              Transaction Comparison
            </h1>
            <p className="text-slate-500 text-sm mt-1">
              Select two recent decodes to compare errors, budgets, and resources side-by-side.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={swap}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-sm font-medium transition-colors"
            >
              ⇄ Swap
            </button>
            <button
              onClick={copyDeepLink}
              disabled={!leftEntry && !rightEntry}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-violet-700 hover:bg-violet-600 disabled:opacity-40 disabled:cursor-not-allowed border border-violet-600 text-white text-sm font-medium transition-colors"
            >
              🔗 Copy Deep Link
            </button>
          </div>
        </div>

        {/* Diff summary banner */}
        {leftEntry && rightEntry && (
          <div
            className={`mb-6 px-4 py-3 rounded-lg border text-sm font-medium flex items-center gap-3 ${
              diffCount > 0
                ? "bg-amber-950/30 border-amber-800/50 text-amber-300"
                : "bg-emerald-950/30 border-emerald-800/50 text-emerald-400"
            }`}
          >
            <span>{diffCount > 0 ? "⚠" : "✓"}</span>
            <span>
              {diffCount > 0
                ? `${diffCount} field${diffCount !== 1 ? "s" : ""} differ between these transactions`
                : "No differences detected across compared fields"}
            </span>
          </div>
        )}

        {/* Two-column slots */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <PairSlot
            label="Transaction A (Left)"
            selected={leftEntry}
            history={history}
            onSelect={setLeft}
            diffFields={diffFields}
            side="left"
          />
          <PairSlot
            label="Transaction B (Right)"
            selected={rightEntry}
            history={history}
            onSelect={setRight}
            diffFields={diffFields}
            side="right"
          />
        </div>

        {/* Field comparison table */}
        {leftEntry && rightEntry && diffFields.length > 0 && (
          <div className="mt-8 bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-800">
              <h2 className="text-sm font-bold text-slate-300 uppercase tracking-wider">
                Field Comparison
              </h2>
            </div>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-800">
                  <th className="text-left px-5 py-2 text-xs text-slate-500 uppercase tracking-wider font-semibold w-1/4">
                    Field
                  </th>
                  <th className="text-left px-5 py-2 text-xs text-slate-500 uppercase tracking-wider font-semibold">
                    Transaction A
                  </th>
                  <th className="text-left px-5 py-2 text-xs text-slate-500 uppercase tracking-wider font-semibold">
                    Transaction B
                  </th>
                </tr>
              </thead>
              <tbody>
                {diffFields.map((field) => (
                  <tr
                    key={field.label}
                    className={`border-b border-slate-800/60 ${field.differs ? "bg-amber-950/10" : ""}`}
                  >
                    <td className="px-5 py-2.5 text-slate-400 font-medium">
                      {field.label}
                      {field.differs && (
                        <span className="ml-2 text-[10px] bg-amber-900/40 border border-amber-700/50 text-amber-300 px-1.5 py-0.5 rounded font-mono">
                          DIFF
                        </span>
                      )}
                    </td>
                    <td className={`px-5 py-2.5 font-mono text-xs ${field.differs ? "text-amber-200" : "text-slate-300"}`}>
                      {field.leftVal}
                    </td>
                    <td className={`px-5 py-2.5 font-mono text-xs ${field.differs ? "text-amber-200" : "text-slate-300"}`}>
                      {field.rightVal}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {history.length === 0 && (
          <div className="mt-16 text-center text-slate-600">
            <p className="text-4xl mb-3">⬡</p>
            <p className="text-sm">No recent transactions found. Decode some transactions first.</p>
          </div>
        )}
      </div>
    </div>
  );
}
