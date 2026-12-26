"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import NetworkSwitcher from "./NetworkSwitcher";
import {
  ServerStatusBanner,
  ServerStatusIndicator,
} from "./ServerStatusIndicator";
import { useServerHealth } from "@/hooks/useServerHealth";
import { triggerTourReplay } from "@/components/shared/OnboardingTour";

const NAV_LINKS = [
  { href: "/", label: "Home" },
  { href: "/decode", label: "Decode" },
  { href: "/trace", label: "Trace" },
  { href: "/debug", label: "Debug" },
];

/** Cycles system → light → dark → system */
function nextPreference(current: ThemePreference): ThemePreference {
  if (current === "system") return "light";
  if (current === "light") return "dark";
  return "system";
}

function ariaLabel(preference: ThemePreference): string {
  if (preference === "system") return "Switch to light theme";
  if (preference === "light") return "Switch to dark theme";
  return "Use system theme";
}

/** SVG icon representing the current theme preference. */
function ThemeIcon({ preference }: { preference: ThemePreference }) {
  if (preference === "light") {
    return (
      <svg
        aria-hidden="true"
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="12" r="5" />
        <line x1="12" y1="1" x2="12" y2="3" />
        <line x1="12" y1="21" x2="12" y2="23" />
        <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
        <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
        <line x1="1" y1="12" x2="3" y2="12" />
        <line x1="21" y1="12" x2="23" y2="12" />
        <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
        <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
      </svg>
    );
  }

  if (preference === "dark") {
    return (
      <svg
        aria-hidden="true"
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z" />
      </svg>
    );
  }

  // system / auto — monitor icon
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
      <line x1="8" y1="21" x2="16" y2="21" />
      <line x1="12" y1="17" x2="12" y2="21" />
    </svg>
  );
}

export default function Header() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [statusDetailsOpen, setStatusDetailsOpen] = useState(false);
  const pathname = usePathname();
  const health = useServerHealth();
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const helpRef = useRef<HTMLDivElement>(null);
  const helpButtonRef = useRef<HTMLButtonElement>(null);

  // Close menu when navigating
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  // Close menu on outside click
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (
        menuRef.current &&
        !menuRef.current.contains(e.target as Node) &&
        !buttonRef.current?.contains(e.target as Node)
      ) {
        setMenuOpen(false);
      }
    }
    if (menuOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [menuOpen]);

  // Close menu on Escape
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (helpOpen) {
          setHelpOpen(false);
          helpButtonRef.current?.focus();
        } else if (menuOpen) {
          setMenuOpen(false);
          buttonRef.current?.focus();
        }
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [menuOpen, helpOpen]);

  // Close help dropdown on outside click
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (
        helpRef.current &&
        !helpRef.current.contains(e.target as Node) &&
        !helpButtonRef.current?.contains(e.target as Node)
      ) {
        setHelpOpen(false);
      }
    }
    if (helpOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [helpOpen]);

  return (
    <header
      className="sticky top-0 z-40 w-full border-b border-slate-800 bg-slate-950/90 backdrop-blur-sm"
      role="banner"
    >
      <nav
        className="max-w-5xl mx-auto px-4 h-14 flex items-center justify-between"
        aria-label="Main navigation"
      >
        {/* Logo */}
        <Link
          href="/"
          className="flex items-center gap-2 text-slate-100 font-bold text-lg hover:text-violet-400 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 rounded"
          aria-label="Grat — Home"
        >
          <span aria-hidden="true">🔬</span>
          <span>Grat</span>
        </Link>

        {/* Desktop nav links */}
        <ul
          className="hidden md:flex items-center gap-1"
          role="list"
          aria-label="Navigation links"
        >
          {NAV_LINKS.map(({ href, label }) => (
            <li key={href}>
              <Link
                href={href}
                aria-current={pathname === href ? "page" : undefined}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 ${
                  pathname === href
                    ? "text-violet-400 bg-violet-950/40"
                    : "text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                }`}
              >
                {label}
              </Link>
            </li>
          ))}
        </ul>

        {/* Desktop network switcher */}
        <div className="hidden md:flex items-center gap-2">
          {/* Help menu */}
          <div className="relative">
            <button
              ref={helpButtonRef}
              type="button"
              onClick={() => setHelpOpen((prev) => !prev)}
              aria-expanded={helpOpen}
              aria-haspopup="true"
              aria-label="Help menu"
              className="flex items-center justify-center w-8 h-8 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 text-sm font-semibold"
            >
              ?
            </button>
            {helpOpen && (
              <div
                ref={helpRef}
                role="menu"
                aria-label="Help options"
                className="absolute right-0 mt-1 w-48 bg-slate-900 border border-slate-700 rounded-lg shadow-xl py-1 z-50"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setHelpOpen(false);
                    triggerTourReplay();
                  }}
                  className="w-full text-left px-4 py-2 text-sm text-slate-300 hover:text-slate-100 hover:bg-slate-800 transition-colors"
                >
                  🔬 Restart tour
                </button>
              </div>
            )}
          </div>
          <ServerStatusIndicator
            snapshot={health.snapshot}
            wasm={health.wasm}
            guidance={health.guidance}
            isChecking={health.isChecking}
            isIdle={health.isIdle}
            pollIntervalMs={health.pollIntervalMs}
            onRetry={() => {
              void health.checkNow();
            }}
            open={statusDetailsOpen}
            onOpenChange={setStatusDetailsOpen}
          />
          <NetworkSwitcher />
        </div>

        {/* Mobile hamburger button */}
        <button
          ref={buttonRef}
          type="button"
          onClick={() => setMenuOpen((prev) => !prev)}
          aria-expanded={menuOpen}
          aria-controls="mobile-menu"
          aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
          className="md:hidden flex items-center justify-center w-9 h-9 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
        >
          {menuOpen ? (
            <svg
              aria-hidden="true"
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          ) : (
            <svg
              aria-hidden="true"
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
          )}
        </button>
      </nav>

      {/* Mobile slide-down menu */}
      <div
        id="mobile-menu"
        ref={menuRef}
        role="region"
        aria-label="Mobile navigation menu"
        aria-hidden={!menuOpen}
        className={`md:hidden overflow-hidden transition-all duration-200 ease-in-out border-t border-slate-800 ${
          menuOpen ? "max-h-80 opacity-100" : "max-h-0 opacity-0"
        }`}
      >
        <ul
          className="px-4 py-3 space-y-1"
          role="list"
          aria-label="Mobile navigation links"
        >
          {NAV_LINKS.map(({ href, label }) => (
            <li key={href}>
              <Link
                href={href}
                aria-current={pathname === href ? "page" : undefined}
                className={`flex items-center px-3 py-2.5 rounded-lg text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 ${
                  pathname === href
                    ? "text-violet-400 bg-violet-950/40"
                    : "text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                }`}
                tabIndex={menuOpen ? 0 : -1}
              >
                {label}
              </Link>
            </li>
          ))}
        </ul>

        {/* Health, Network + theme in mobile menu */}
        <div className="px-4 pb-4 pt-1 border-t border-slate-800/50 space-y-3">
          <div>
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
              Server Status
            </p>
            <ServerStatusIndicator
              snapshot={health.snapshot}
              wasm={health.wasm}
              guidance={health.guidance}
              isChecking={health.isChecking}
              isIdle={health.isIdle}
              pollIntervalMs={health.pollIntervalMs}
              onRetry={() => {
                void health.checkNow();
              }}
            />
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
              Network
            </p>
            <NetworkSwitcher />
          </div>
          <div className="flex items-center gap-3">
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              Theme
            </p>
            <button
              type="button"
              onClick={() => setPreference(nextPreference(preference))}
              aria-label={ariaLabel(preference)}
              className="flex items-center justify-center w-8 h-8 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
            >
              <ThemeIcon preference={preference} />
            </button>
          </div>
        </div>
      </div>

      {/* Subtle degraded / offline status banner with actionable guidance */}
      <ServerStatusBanner
        snapshot={health.snapshot}
        wasm={health.wasm}
        guidance={health.guidance}
        isChecking={health.isChecking}
        onInspectStatus={() => setStatusDetailsOpen(true)}
        onRetry={() => {
          void health.checkNow();
        }}
      />
    </header>
  );
}
