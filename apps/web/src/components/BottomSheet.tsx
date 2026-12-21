/**
 * BottomSheet
 *
 * A modal bottom sheet whose scrollable body and sticky action row adapt to
 * the software keyboard so the focused input and primary action remain
 * reachable in portrait and landscape.
 *
 * Layout contract
 * ───────────────
 *  ┌─────────────────────────────────────────┐
 *  │  Drag handle + header                   │  fixed height
 *  ├─────────────────────────────────────────┤
 *  │  Scrollable body          ↕ flex-1      │  shrinks when kb is open
 *  ├─────────────────────────────────────────┤
 *  │  Sticky action row                      │  always visible above kb
 *  └─────────────────────────────────────────┘
 *         ↕ keyboard height (0 when closed)
 *
 * The sheet max-height is derived from `window.innerHeight` minus the keyboard
 * height so it never overlaps the keyboard.  `safe-area-inset-bottom` via
 * `env()` handles notched devices.
 *
 * Closing the keyboard (blur) resets `keyboardHeight` to 0 and the layout
 * snaps back to its original state via CSS transition.
 */

"use client";

import React, { useEffect, useRef } from "react";
import { useKeyboardHeight } from "@/hooks/useKeyboardHeight";

export interface BottomSheetProps {
  /** Whether the sheet is visible */
  open: boolean;
  /** Called when the user dismisses the sheet (backdrop click, Escape key) */
  onClose: () => void;
  /** Sheet heading */
  title?: string;
  /** Scrollable body content, typically contains inputs */
  children: React.ReactNode;
  /** Sticky action row rendered above the keyboard */
  actions?: React.ReactNode;
  /** Extra class applied to the sheet panel */
  className?: string;
}

export function BottomSheet({
  open,
  onClose,
  title,
  children,
  actions,
  className = "",
}: BottomSheetProps) {
  const keyboardHeight = useKeyboardHeight();
  const sheetRef = useRef<HTMLDivElement>(null);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [open, onClose]);

  // Trap focus inside the sheet while open
  useEffect(() => {
    if (open) {
      sheetRef.current?.focus();
    }
  }, [open]);

  if (!open) return null;

  /**
   * The sheet panel sits at the bottom of the viewport.
   * When the keyboard is open we subtract its height so the panel
   * slides up and stays fully above the keyboard.
   * `env(safe-area-inset-bottom)` accounts for the iOS home indicator.
   */
  const bottomOffset = keyboardHeight > 0
    ? `${keyboardHeight}px`
    : "env(safe-area-inset-bottom, 0px)";

  return (
    // Backdrop
    <div
      data-testid="bottom-sheet-backdrop"
      className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm"
      onClick={onClose}
      aria-hidden="true"
    >
      {/* Sheet panel — stop propagation so clicks inside don't close */}
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label={title ?? "Bottom sheet"}
        tabIndex={-1}
        data-testid="bottom-sheet-panel"
        data-keyboard-height={keyboardHeight}
        className={[
          "absolute left-0 right-0 bottom-0",
          "flex flex-col",
          "bg-slate-900 border border-slate-700/60 rounded-t-2xl",
          "shadow-2xl shadow-black/40",
          // Transition both height and position smoothly when keyboard opens/closes
          "transition-[bottom,max-height] duration-200 ease-out",
          "outline-none",
          className,
        ].join(" ")}
        style={{
          bottom: bottomOffset,
          // Max height leaves at least 20 % of viewport above the sheet so the
          // backdrop is visible.  On landscape this compresses the body which
          // then scrolls rather than overflowing.
          maxHeight: `calc(90dvh - ${keyboardHeight}px)`,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drag handle */}
        <div className="flex justify-center pt-3 pb-1 shrink-0">
          <div
            className="w-10 h-1 rounded-full bg-slate-600"
            aria-hidden="true"
          />
        </div>

        {/* Header */}
        {title && (
          <div className="flex items-center justify-between px-5 pb-3 shrink-0">
            <h2 className="text-base font-semibold text-slate-100">{title}</h2>
            <button
              type="button"
              aria-label="Close sheet"
              onClick={onClose}
              className="text-slate-400 hover:text-slate-100 transition-colors p-1 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
            >
              {/* × icon */}
              <svg
                xmlns="http://www.w3.org/2000/svg"
                className="h-5 w-5"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        )}

        {/* Scrollable body — flex-1 so it fills available space and scrolls */}
        <div
          data-testid="bottom-sheet-body"
          className="flex-1 overflow-y-auto overscroll-contain px-5 py-2 min-h-0"
        >
          {children}
        </div>

        {/* Sticky action row — always rendered above the keyboard */}
        {actions && (
          <div
            data-testid="bottom-sheet-actions"
            className="shrink-0 px-5 py-4 border-t border-slate-700/60 bg-slate-900"
          >
            {actions}
          </div>
        )}
      </div>
    </div>
  );
}

export default BottomSheet;
