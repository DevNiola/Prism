"use client";

import { useAccessibilityStore } from "@/store/accessibility";

interface ResourceProfileProps {
  profile: {
    cpu_used: number;
    memory_used: number;
    cpu_limit: number;
    memory_limit: number;
    read_bytes: number;
    read_limit: number;
    write_bytes: number;
    write_limit: number;
  };
}

/** Returns Tailwind color class + an accessible label for a usage percentage. */
function usageTheme(
  pct: number,
  palette: "default" | "colorblind"
): { bar: string; icon: string; label: string } {
  if (palette === "colorblind") {
    // Deuteranopia/protanopia-safe: use blue shades + position/icon instead of red/green
    if (pct > 90) return { bar: "bg-blue-400", icon: "▲", label: "Critical" };
    if (pct > 70) return { bar: "bg-blue-300", icon: "◆", label: "High" };
    return { bar: "bg-blue-200", icon: "●", label: "Normal" };
  }
  if (pct > 90) return { bar: "bg-red-500", icon: "▲", label: "Critical" };
  if (pct > 70) return { bar: "bg-yellow-500", icon: "◆", label: "High" };
  return { bar: "bg-green-500", icon: "●", label: "Normal" };
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB"];
  const i = Math.min(Math.floor(Math.log2(bytes) / 10), units.length - 1);
  return `${(bytes / (1 << (i * 10))).toFixed(i > 0 ? 2 : 0)} ${units[i]}`;
}

function ResourceBar({
  label,
  used,
  limit,
  format,
  palette,
}: {
  label: string;
  used: number;
  limit: number;
  format?: (v: number) => string;
  palette: "default" | "colorblind";
}) {
  const percentage = limit > 0 ? (used / limit) * 100 : 0;
  const displayValue = format ? format(used) : used.toLocaleString();
  const displayLimit = format ? format(limit) : limit.toLocaleString();
  const theme = usageTheme(percentage, palette);

  return (
    <div>
      <div className="flex justify-between mb-2">
        <span className="text-sm font-medium flex items-center gap-1.5">
          {/* Redundant icon encoding */}
          <span
            aria-hidden="true"
            className="text-xs"
            title={theme.label}
          >
            {theme.icon}
          </span>
          {label}
        </span>
        <span className="text-sm text-gray-400">
          {displayValue} / {displayLimit}{" "}
          <span className="text-gray-500">({percentage.toFixed(1)}%)</span>
        </span>
      </div>
      <div
        role="progressbar"
        aria-valuenow={Math.round(percentage)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${label} usage: ${theme.label} at ${percentage.toFixed(1)}%`}
        className="w-full bg-gray-700 rounded-full h-4"
      >
        <div
          className={`h-4 rounded-full transition-all duration-300 ${theme.bar}`}
          style={{ width: `${Math.min(percentage, 100)}%` }}
        />
      </div>
    </div>
  );
}

export function ResourceProfile({ profile }: ResourceProfileProps) {
  const { palette, togglePalette } = useAccessibilityStore();

  return (
    <div className="bg-white rounded-lg shadow p-6">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-xl font-semibold">Resource Profile</h2>
        <button
          onClick={togglePalette}
          aria-pressed={palette === "colorblind"}
          title={
            palette === "colorblind"
              ? "Switch to default color palette"
              : "Switch to color-blind safe palette"
          }
          className={`text-xs px-2.5 py-1 rounded border font-medium transition-colors ${
            palette === "colorblind"
              ? "bg-blue-100 border-blue-400 text-blue-700"
              : "bg-gray-100 border-gray-300 text-gray-600 hover:bg-gray-200"
          }`}
        >
          {palette === "colorblind" ? "👁 Color-blind safe" : "👁 Default palette"}
        </button>
      </div>

      <div className="space-y-6">
        <ResourceBar
          label="CPU Instructions"
          used={profile.cpu_used}
          limit={profile.cpu_limit}
          palette={palette}
        />
        <ResourceBar
          label="Memory"
          used={profile.memory_used}
          limit={profile.memory_limit}
          format={formatBytes}
          palette={palette}
        />
        <ResourceBar
          label="Read Bytes"
          used={profile.read_bytes}
          limit={profile.read_limit}
          format={formatBytes}
          palette={palette}
        />
        <ResourceBar
          label="Write Bytes"
          used={profile.write_bytes}
          limit={profile.write_limit}
          format={formatBytes}
          palette={palette}
        />
      </div>

      {profile.cpu_limit > 0 && profile.cpu_used / profile.cpu_limit > 0.9 && (
        <div className="mt-4 p-3 bg-yellow-50 border border-yellow-200 rounded flex items-start gap-2">
          {/* Redundant icon — visible regardless of color perception */}
          <span aria-hidden="true" className="text-yellow-600 font-bold mt-0.5">▲</span>
          <p className="text-sm text-yellow-800">
            Resource usage is approaching limits. Consider optimizing contract code.
          </p>
        </div>
      )}
    </div>
  );
}

export default ResourceProfile;
