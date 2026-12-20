"use client";

import {
  createContext,
  useCallback,
  useEffect,
  useState,
  type ReactNode,
} from "react";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export interface ThemeContextValue {
  /** What the user has explicitly chosen (or 'system' if unset). */
  preference: ThemePreference;
  /** The actual theme in effect — 'system' resolved against prefers-color-scheme. */
  resolved: ResolvedTheme;
  /** Directly set a preference, or omit to cycle system → light → dark → system. */
  setPreference: (p?: ThemePreference) => void;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);

const STORAGE_KEY = "prism-theme";
const CYCLE: ThemePreference[] = ["system", "light", "dark"];

/** Reads the OS colour scheme. Safe to call in SSR (defaults to 'dark'). */
function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined") return "dark";
  return window.matchMedia("(prefers-color-scheme: light)").matches
    ? "light"
    : "dark";
}

function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === "system") return getSystemTheme();
  return preference;
}

function readStoredPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark" || stored === "system") {
      return stored;
    }
  } catch {
    // localStorage unavailable (e.g. private browsing in some browsers)
  }
  return "system";
}

function applyTheme(resolved: ResolvedTheme) {
  document.documentElement.setAttribute("data-theme", resolved);
}

interface ThemeProviderProps {
  children: ReactNode;
}

export function ThemeProvider({ children }: ThemeProviderProps) {
  const [preference, setPreferenceState] = useState<ThemePreference>("system");
  const [resolved, setResolved] = useState<ResolvedTheme>("dark");

  // Initialise from localStorage on first mount
  useEffect(() => {
    const stored = readStoredPreference();
    const r = resolveTheme(stored);
    setPreferenceState(stored);
    setResolved(r);
    applyTheme(r);
  }, []);

  // Keep in sync when the OS preference changes while 'system' is selected
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: light)");

    function handleChange() {
      setPreferenceState((current) => {
        if (current === "system") {
          const r = getSystemTheme();
          setResolved(r);
          applyTheme(r);
        }
        return current;
      });
    }

    mq.addEventListener("change", handleChange);
    return () => mq.removeEventListener("change", handleChange);
  }, []);

  const setPreference = useCallback((p?: ThemePreference) => {
    setPreferenceState((current) => {
      const next =
        p ?? CYCLE[(CYCLE.indexOf(current) + 1) % CYCLE.length];
      const r = resolveTheme(next);
      setResolved(r);
      applyTheme(r);
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // ignore write failures
      }
      return next;
    });
  }, []);

  return (
    <ThemeContext.Provider value={{ preference, resolved, setPreference }}>
      {children}
    </ThemeContext.Provider>
  );
}

/**
 * Inline script injected into <head> before first paint.
 * Reads localStorage and sets data-theme synchronously so there is no
 * flash-of-wrong-theme before React hydrates the ThemeProvider.
 */
export const themeScript = `(function(){
  try {
    var stored = localStorage.getItem('prism-theme');
    var pref = (stored === 'light' || stored === 'dark' || stored === 'system') ? stored : 'system';
    var resolved = pref === 'system'
      ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
      : pref;
    document.documentElement.setAttribute('data-theme', resolved);
  } catch(e) {}
})();`;
