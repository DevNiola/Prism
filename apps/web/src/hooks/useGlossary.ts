"use client";

import { useEffect, useState } from "react";
import { loadGlossary, type GlossaryIndex } from "@/lib/glossary";

export interface UseGlossaryResult {
  /** Resolved index, or null until the generated glossary artifact loads. */
  index: GlossaryIndex | null;
}

/**
 * Subscribes a component to the shared glossary index. All callers reuse the
 * module-level cache in {@link loadGlossary}, so mounting many tooltip
 * triggers across report views still results in a single fetch.
 */
export function useGlossary(): UseGlossaryResult {
  const [index, setIndex] = useState<GlossaryIndex | null>(null);

  useEffect(() => {
    let active = true;
    loadGlossary().then((resolved) => {
      if (active) setIndex(resolved);
    });
    return () => {
      active = false;
    };
  }, []);

  return { index };
}
