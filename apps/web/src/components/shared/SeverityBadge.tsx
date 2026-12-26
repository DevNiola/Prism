"use client";

import { useAccessibilityStore } from "@/store/accessibility";

export type Severity = "fatal" | "error" | "warning" | "info";

interface SeverityBadgeProps {
  severity: Severity | string;
  /** Render as a larger pill (default) or a compact inline chip. */
  size?: "default" | "compact";
}

interface SeverityStyle {
  /** Background + border + text classes for default palette */
  default: string;
  /** Background + border + text classes for color-blind-safe palette */
  colorblind: string;
  /** Icon/symbol that provides redundant encoding regardless of palette */
  icon: string;
  /** ARIA label for the icon */
  iconLabel: string;
  /** Short text label used in compact mode */
  label: string;
}

const SEVERITY_STYLES: Record<string, SeverityStyle> = {
  fatal: {
    default: "bg-red-950/40 border-red-900/50 text-red-400",
    colorblind: "bg-blue-950/40 border-blue-700/60 text-blue-300",
    icon: "✕",
    iconLabel: "Fatal",
    label: "FATAL",
  },
  error: {
    default: "bg-red-950/40 border-red-900/50 text-red-400",
    colorblind: "bg-orange-950/40 border-orange-700/60 text-orange-300",
    icon: "⚠",
    iconLabel: "Error",
    label: "ERROR",
  },
  warning: {
    default: "bg-amber-950/40 border-amber-900/50 text-amber-400",
    colorblind: "bg-yellow-950/40 border-yellow-600/60 text-yellow-200",
    icon: "△",
    iconLabel: "Warning",
    label: "WARNING",
  },
  info: {
    default: "bg-blue-950/40 border-blue-900/50 text-blue-400",
    colorblind: "bg-slate-800/60 border-slate-600/60 text-slate-300",
    icon: "ℹ",
    iconLabel: "Info",
    label: "INFO",
  },
};

const FALLBACK: SeverityStyle = {
  default: "bg-slate-950/40 border-slate-900/50 text-slate-400",
  colorblind: "bg-slate-800/60 border-slate-600/60 text-slate-300",
  icon: "·",
  iconLabel: "Unknown",
  label: "UNKNOWN",
};

export default function SeverityBadge({ severity, size = "default" }: SeverityBadgeProps) {
  const { palette } = useAccessibilityStore();
  const key = severity.toLowerCase();
  const style = SEVERITY_STYLES[key] ?? FALLBACK;

  const colorClass = palette === "colorblind" ? style.colorblind : style.default;
  const sizeClass =
    size === "compact"
      ? "text-[10px] px-1.5 py-0.5 gap-1"
      : "text-xs px-2.5 py-1 gap-1.5";

  return (
    <span
      role="img"
      aria-label={`Severity: ${style.iconLabel}`}
      className={`inline-flex items-center rounded border font-medium ${colorClass} ${sizeClass}`}
    >
      {/* Icon provides redundant encoding — visible in all palettes */}
      <span aria-hidden="true" className="font-bold leading-none">
        {style.icon}
      </span>
      {style.label}
    </span>
  );
}
