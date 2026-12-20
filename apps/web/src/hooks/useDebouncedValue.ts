"use client";

import { useEffect, useState } from "react";

/**
 * Returns `value` delayed by `delayMs`. Used to keep the glossary term scan
 * off the hot path while report text streams in or re-renders rapidly.
 */
export function useDebouncedValue<T>(value: T, delayMs = 120): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
