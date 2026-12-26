"use client";

import { useDensityStore } from "@/store/density";

interface ExecutionTimelineProps {
  nodes: any[];
  resourceProfile?: {
    read_bytes: number;
    read_limit: number;
    write_bytes: number;
    write_limit: number;
  };
}

export function ExecutionTimeline({ nodes, resourceProfile }: ExecutionTimelineProps) {
  const { density } = useDensityStore();
  const compact = density === "compact";

  const isApproachingReadLimit =
    resourceProfile &&
    resourceProfile.read_limit > 0 &&
    resourceProfile.read_bytes / resourceProfile.read_limit > 0.9;
  const isApproachingWriteLimit =
    resourceProfile &&
    resourceProfile.write_limit > 0 &&
    resourceProfile.write_bytes / resourceProfile.write_limit > 0.9;

  return (
    <div className={`bg-white rounded-lg shadow ${compact ? "p-3" : "p-6"}`}>
      <div className={`flex items-center justify-between ${compact ? "mb-2" : "mb-4"}`}>
        <h2 className={`font-semibold ${compact ? "text-base" : "text-xl"}`}>
          Execution Timeline
        </h2>
        {(isApproachingReadLimit || isApproachingWriteLimit) && (
          <span className="px-3 py-1 bg-red-100 text-red-800 text-xs font-medium rounded-full flex items-center gap-1">
            <span aria-hidden="true">⚠</span>
            Storage IO Warning (Approaching limit)
          </span>
        )}
      </div>

      <div className={compact ? "space-y-1" : "space-y-2"}>
        {nodes.map((node, idx) => (
          <div
            key={idx}
            className={`border border-gray-200 rounded hover:bg-gray-50 transition-colors ${compact ? "px-2 py-1" : "p-3"}`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <span className="text-xs font-mono text-gray-500">#{idx}</span>
                <span className={`font-mono ${compact ? "text-xs" : "text-sm"}`}>
                  {node.node?.event_type || "Unknown"}
                </span>
              </div>
              <span className="text-xs text-gray-500 truncate max-w-[40%]">
                {node.path?.join(" → ") || "root"}
              </span>
            </div>
            {/* In compact mode, raw data is hidden to reduce noise */}
            {!compact && node.node?.data && (
              <pre className="mt-2 text-xs text-gray-600 overflow-x-auto">
                {JSON.stringify(node.node.data, null, 2)}
              </pre>
            )}
          </div>
        ))}
      </div>

      {nodes.length === 0 && (
        <p className="text-gray-500 text-center py-8">
          No trace nodes yet. Waiting for trace data...
        </p>
      )}
    </div>
  );
}

export default ExecutionTimeline;
