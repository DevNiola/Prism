"use client";

import { useDensityStore } from "@/store/density";

/**
 * A compact toggle button that switches between comfortable and compact density.
 * Drop it into any page header — it reads/writes the shared persisted store.
 */
export default function DensityToggle() {
  const { density, toggle } = useDensityStore();
  const isCompact = density === "compact";

  return (
    <button
      onClick={toggle}
      aria-pressed={isCompact}
      title={isCompact ? "Switch to comfortable density" : "Switch to compact density"}
      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors min-w-[44px] min-h-[44px] justify-center ${
        isCompact
          ? "bg-violet-900/40 border-violet-700/60 text-violet-300 hover:bg-violet-900/60"
          : "bg-slate-800 border-slate-700 text-slate-400 hover:bg-slate-700 hover:text-slate-200"
      }`}
    >
      <span aria-hidden="true">{isCompact ? "⊟" : "⊞"}</span>
      {isCompact ? "Compact" : "Comfortable"}
    </button>
  );
}
