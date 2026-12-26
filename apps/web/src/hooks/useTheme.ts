"use client";

import { useContext } from "react";
import { ThemeContext, type ThemeContextValue } from "@/components/shared/ThemeProvider";

/**
 * Returns the current theme preference and a setter to change it.
 *
 * - `preference`: what the user explicitly chose — `'system'`, `'light'`, or `'dark'`
 * - `resolved`: the actual theme in effect after resolving `'system'` against
 *   `prefers-color-scheme` — always `'light'` or `'dark'`
 * - `setPreference`: cycles or directly sets the preference
 */
export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used inside <ThemeProvider>");
  }
  return ctx;
}
