"use client";

import {
  useId,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useGlossary } from "@/hooks/useGlossary";
import { glossaryDocHref } from "@/lib/glossary";

interface GlossaryTermProps {
  /** Glossary slug (e.g. "budget") to pull the definition from. */
  slug: string;
  /** Visible text of the tooltip trigger. */
  children: ReactNode;
  className?: string;
}

/**
 * Inline glossary tooltip trigger. Renders its children as a dotted-underline
 * button that opens the term's definition on click, keyboard focus, Enter and
 * Space, and closes on Escape, blur, moving the pointer away, or the panel's
 * own dismiss button — so keyboard users can open and dismiss it without a
 * pointer. Until the glossary artifact has loaded it renders plain text.
 */
export default function GlossaryTerm({
  slug,
  children,
  className = "",
}: GlossaryTermProps) {
  const { index } = useGlossary();
  const entry = index?.bySlug[slug];
  const tooltipId = useId();
  const [open, setOpen] = useState(false);

  if (!entry) return <>{children}</>;

  // Keep the visible label in the accessible name so static labels such as
  // "Resource Usage" still announce themselves alongside the glossary term.
  const label = typeof children === "string" ? children : entry.term;

  const close = () => setOpen(false);

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Escape" && open) {
      event.stopPropagation();
      close();
    }
  };

  return (
    <span
      className={`relative inline-block ${className}`}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={close}
    >
      <button
        type="button"
        className="cursor-help text-inherit underline decoration-dotted decoration-1 underline-offset-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={tooltipId}
        aria-describedby={open ? tooltipId : undefined}
        aria-label={`${label}: show ${entry.term} definition`}
        onClick={() => setOpen((current) => !current)}
        onFocus={() => setOpen(true)}
        onBlur={close}
        onKeyDown={handleKeyDown}
      >
        {children}
      </button>
      {open && (
        <span
          role="tooltip"
          id={tooltipId}
          className="absolute left-0 top-full z-30 mt-1 block w-72 max-w-[80vw] rounded-lg border border-violet-800 bg-slate-950 p-3 text-left text-xs leading-relaxed text-slate-200 shadow-xl"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <span className="mb-1 flex items-start justify-between gap-2">
            <strong className="text-violet-300">{entry.term}</strong>
            <button
              type="button"
              onClick={close}
              aria-label={`Dismiss ${entry.term} definition`}
              className="shrink-0 rounded px-1 text-slate-400 hover:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
            >
              ✕
            </button>
          </span>
          <span className="block text-slate-300">{entry.definition}</span>
          <a
            href={glossaryDocHref(entry.slug)}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-2 inline-block text-violet-300 underline underline-offset-2 hover:text-violet-200"
            onMouseDown={(event) => event.preventDefault()}
          >
            Read the full glossary
          </a>
        </span>
      )}
    </span>
  );
}
