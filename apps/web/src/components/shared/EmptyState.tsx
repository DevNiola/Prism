"use client";

import { useEffect } from "react";
import {
  useOnboardingStore,
  NUDGE_COPY,
  type NudgePage,
} from "@/store/onboarding";

interface EmptyStateProps {
  /** Which page this nudge belongs to — controls copy and which checklist item it references. */
  page: NudgePage;
  /** Optional icon override (emoji or any inline element). */
  icon?: string;
}

/**
 * Renders a contextual nudge the first time a user visits a relevant page.
 * Once the nudge has been seen it is never shown again (persisted via onboarding store).
 */
export default function EmptyState({ page, icon = "⬡" }: EmptyStateProps) {
  const { nudgesSeen, completed, markNudgeSeen } = useOnboardingStore();
  const nudge = NUDGE_COPY[page];

  const alreadySeen = nudgesSeen[page];
  const alreadyCompleted = completed[nudge.item];

  // Mark as seen on first render
  useEffect(() => {
    if (!alreadySeen) {
      markNudgeSeen(page);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Don't show if already seen or the linked checklist item is done
  if (alreadySeen || alreadyCompleted) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-col items-center gap-3 py-10 px-6 text-center animate-in fade-in slide-in-from-bottom-3 duration-400"
    >
      <span className="text-4xl" aria-hidden="true">
        {icon}
      </span>
      <h3 className="text-base font-semibold text-slate-200">{nudge.title}</h3>
      <p className="text-sm text-slate-500 max-w-xs">{nudge.body}</p>
      <span className="inline-flex items-center gap-1.5 mt-1 text-xs text-violet-400 bg-violet-950/40 border border-violet-800/40 px-3 py-1 rounded-full">
        <span>📋</span> Part of your getting-started checklist
      </span>
    </div>
  );
}
