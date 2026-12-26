"use client";

import { Fragment, useMemo, type ReactNode } from "react";
import GlossaryTerm from "@/components/shared/GlossaryTerm";
import { useGlossary } from "@/hooks/useGlossary";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";

interface GlossaryTextProps {
  /** Report copy to annotate with glossary tooltips. */
  text?: string | null;
}

/**
 * Renders report copy with every glossary term occurrence wrapped in a
 * keyboard-accessible tooltip trigger. Until the shared glossary index loads,
 * or when no term occurs, it renders the text unchanged.
 */
export default function GlossaryText({ text }: GlossaryTextProps) {
  const { index } = useGlossary();
  const debouncedText = useDebouncedValue(text ?? "");

  const nodes = useMemo<ReactNode[]>(() => {
    if (!debouncedText) return [];
    if (!index) return [debouncedText];

    const matches = index.match(debouncedText);
    if (matches.length === 0) return [debouncedText];

    const parts: ReactNode[] = [];
    let cursor = 0;
    for (const { start, end, entry } of matches) {
      if (start > cursor) parts.push(debouncedText.slice(cursor, start));
      parts.push(
        <GlossaryTerm key={`${entry.slug}-${start}`} slug={entry.slug}>
          {debouncedText.slice(start, end)}
        </GlossaryTerm>,
      );
      cursor = end;
    }
    if (cursor < debouncedText.length) parts.push(debouncedText.slice(cursor));
    return parts;
  }, [debouncedText, index]);

  return <Fragment>{nodes}</Fragment>;
}
