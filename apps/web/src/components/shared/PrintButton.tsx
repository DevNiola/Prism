"use client";
export default function PrintButton() {
  return (
    <button
      onClick={() => window.print()}
      className="btn-press inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-lg transition-colors no-print"
      aria-label="Print report"
    >
      🖨 Print report
    </button>
  );
}
