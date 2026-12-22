import type { BudgetEntry, ResourceProfileResponse } from "@/lib/api";

interface ResourceProfileProps {
  profile: ResourceProfileResponse;
}

function ResourceBar({
  label,
  used,
  limit,
  format,
}: {
  label: string;
  used: number;
  limit: number;
  format?: (v: number) => string;
}) {
  const percentage = limit > 0 ? (used / limit) * 100 : 0;
  const displayValue = format ? format(used) : used.toLocaleString();
  const displayLimit = format ? format(limit) : limit.toLocaleString();

  return (
    <div>
      <div className="flex justify-between mb-2">
        <span className="text-sm font-medium">{label}</span>
        <span className="text-sm text-gray-600">
          {displayValue} / {displayLimit} ({percentage.toFixed(1)}%)
        </span>
      </div>
      <div className="w-full bg-gray-200 rounded-full h-4">
        <div
          className={`h-4 rounded-full transition-all duration-300 ${
            percentage > 90
              ? "bg-red-500"
              : percentage > 70
                ? "bg-yellow-500"
                : "bg-green-500"
          }`}
          style={{ width: `${Math.min(percentage, 100)}%` }}
        />
      </div>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB"];
  const i = Math.min(Math.floor(Math.log2(bytes) / 10), units.length - 1);
  return `${(bytes / (1 << (i * 10))).toFixed(i > 0 ? 2 : 0)} ${units[i]}`;
}

/** Renders a top-N breakdown table for host functions or contract methods. */
function BreakdownTable({
  title,
  entries,
  totalCpu,
}: {
  title: string;
  entries: BudgetEntry[];
  totalCpu: number;
}) {
  if (entries.length === 0) return null;

  return (
    <div>
      <h3 className="text-base font-semibold mb-2">{title}</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left border-collapse">
          <thead>
            <tr className="border-b border-gray-200 text-gray-500">
              <th className="py-1 pr-4 font-medium">Name</th>
              <th className="py-1 pr-4 font-medium text-right">Calls</th>
              <th className="py-1 pr-4 font-medium text-right">CPU (insns)</th>
              <th className="py-1 pr-4 font-medium text-right">CPU %</th>
              <th className="py-1 font-medium text-right">Memory</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => {
              const cpuPct =
                totalCpu > 0
                  ? ((entry.cpu_instructions / totalCpu) * 100).toFixed(1)
                  : "0.0";
              const isHot = parseFloat(cpuPct) > 20;
              return (
                <tr
                  key={entry.name}
                  className="border-b border-gray-100 hover:bg-gray-50"
                >
                  <td className="py-1 pr-4 font-mono">{entry.name}</td>
                  <td className="py-1 pr-4 text-right text-gray-600">
                    {entry.invocation_count}
                  </td>
                  <td className="py-1 pr-4 text-right">
                    {entry.cpu_instructions.toLocaleString()}
                  </td>
                  <td
                    className={`py-1 pr-4 text-right font-medium ${
                      isHot ? "text-red-600" : "text-gray-700"
                    }`}
                  >
                    {cpuPct}%
                  </td>
                  <td className="py-1 text-right text-gray-600">
                    {formatBytes(entry.memory_bytes)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ResourceProfile({ profile }: ResourceProfileProps) {
  const hostFnBreakdown = profile.host_fn_breakdown ?? [];
  const methodBreakdown = profile.method_breakdown ?? [];
  const hasBreakdown = hostFnBreakdown.length > 0 || methodBreakdown.length > 0;

  return (
    <div className="bg-white rounded-lg shadow p-6">
      <h2 className="text-xl font-semibold mb-4">Resource Profile</h2>

      <div className="space-y-6">
        <ResourceBar
          label="CPU Instructions"
          used={profile.cpu_used}
          limit={profile.cpu_limit}
        />
        <ResourceBar
          label="Memory"
          used={profile.memory_used}
          limit={profile.memory_limit}
          format={(v) => formatBytes(v)}
        />
        <ResourceBar
          label="Read Bytes"
          used={profile.read_bytes ?? 0}
          limit={profile.read_limit ?? 0}
          format={(v) => formatBytes(v)}
        />
        <ResourceBar
          label="Write Bytes"
          used={profile.write_bytes ?? 0}
          limit={profile.write_limit ?? 0}
          format={(v) => formatBytes(v)}
        />
      </div>

      {profile.cpu_limit > 0 && profile.cpu_used / profile.cpu_limit > 0.9 && (
        <div className="mt-4 p-3 bg-yellow-50 border border-yellow-200 rounded">
          <p className="text-sm text-yellow-800">
            Resource usage is approaching limits. Consider optimizing contract
            code.
          </p>
        </div>
      )}

      {hasBreakdown && (
        <div className="mt-6 space-y-6 border-t border-gray-100 pt-6">
          <h3 className="text-base font-semibold text-gray-700">
            Budget Breakdown
          </h3>

          <BreakdownTable
            title="By Contract Method"
            entries={methodBreakdown}
            totalCpu={profile.cpu_used}
          />

          <BreakdownTable
            title="By Host Function"
            entries={hostFnBreakdown}
            totalCpu={profile.cpu_used}
          />
        </div>
      )}
    </div>
  );
}

export default ResourceProfile;
