"use client";

import {
  useOnboardingStore,
  CHECKLIST_COPY,
  type ChecklistItem,
} from "@/store/onboarding";

const ITEMS: ChecklistItem[] = [
  "decode_tx",
  "open_trace",
  "set_breakpoint",
  "run_whatif",
];

function CheckIcon({ done }: { done: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`flex items-center justify-center w-5 h-5 rounded-full border text-xs font-bold flex-shrink-0 ${
        done
          ? "bg-emerald-500/20 border-emerald-500 text-emerald-400"
          : "bg-slate-800 border-slate-600 text-slate-600"
      }`}
    >
      {done ? "✓" : "○"}
    </span>
  );
}

export default function OnboardingTour() {
  const { completed, dismissed, dismiss } = useOnboardingStore();

  if (dismissed) return null;

  const doneCount = ITEMS.filter((k) => completed[k]).length;
  const allDone = doneCount === ITEMS.length;
  const progressPct = Math.round((doneCount / ITEMS.length) * 100);

  return (
    <aside
      role="complementary"
      aria-label="Getting started checklist"
      className="bg-slate-900 border border-slate-800 rounded-xl p-5 w-full max-w-sm shadow-lg"
    >
      {/* Header */}
      <div className="flex items-start justify-between mb-3">
        <div>
          <h2 className="text-sm font-bold text-slate-200">
            {allDone ? "🎉 All done!" : "Getting started"}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {doneCount} of {ITEMS.length} completed
          </p>
        </div>
        <button
          onClick={dismiss}
          aria-label="Dismiss checklist"
          className="text-slate-600 hover:text-slate-400 text-lg leading-none transition-colors"
        >
          ×
        </button>
      </div>

      {/* Progress bar */}
      <div
        role="progressbar"
        aria-valuenow={progressPct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Onboarding progress"
        className="w-full h-1.5 rounded-full bg-slate-800 mb-4 overflow-hidden"
      >
        <div
          className="h-full rounded-full bg-violet-500 transition-all duration-500"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* Checklist */}
      <ul className="space-y-3">
        {ITEMS.map((key) => {
          const done = completed[key];
          const copy = CHECKLIST_COPY[key];
          return (
            <li key={key} className="flex items-start gap-3">
              <CheckIcon done={done} />
              <div className={done ? "opacity-50" : ""}>
                <p className={`text-sm font-medium ${done ? "line-through text-slate-500" : "text-slate-200"}`}>
                  {copy.label}
                </p>
                <p className="text-xs text-slate-500 mt-0.5">{copy.description}</p>
              </div>
            </li>
          );
        })}
      </ul>

      {allDone && (
        <div className="mt-4 pt-4 border-t border-slate-800 text-center">
          <p className="text-xs text-emerald-400">
            You have explored all key workflows. Happy debugging!
          </p>
        </div>
      )}
    </aside>
  );
}
