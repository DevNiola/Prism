"use client";

import { useState } from "react";
import type { TransactionContext, FeeBreakdown } from "@/lib/types";
import { useDensityStore } from "@/store/density";

interface Props {
  context: TransactionContext;
}

function formatFee(stroops: number): string {
  return `${stroops.toLocaleString()} stroops`;
}

function formatOptFee(stroops?: number): string {
  return stroops !== undefined ? formatFee(stroops) : "N/A";
}

function FeeRow({
  label,
  value,
  sub,
  variant = "default",
  compact,
}: {
  label: string;
  value: string;
  sub?: boolean;
  variant?: "default" | "accent" | "success" | "warning" | "muted" | "meta";
  compact?: boolean;
}) {
  const variantClass: Record<string, string> = {
    default: "text-gray-200",
    accent: "text-white font-semibold",
    success: "text-green-400",
    warning: "text-yellow-400",
    muted: "text-gray-400",
    meta: "text-blue-300",
  };

  return (
    <div className={`flex justify-between ${sub ? "pl-4" : ""} ${compact ? "py-0" : "py-0.5"}`}>
      <span className="text-gray-400">{label}</span>
      <span className={variantClass[variant]}>{value}</span>
    </div>
  );
}

function FeeBreakdownPanel({ fee, compact }: { fee: FeeBreakdown; compact: boolean }) {
  const [open, setOpen] = useState(!compact);

  return (
    <section aria-labelledby="fee-breakdown-heading">
      <div className="flex items-center justify-between mb-1">
        <h3
          id="fee-breakdown-heading"
          className="text-xs font-semibold uppercase tracking-wider text-gray-500"
        >
          Fee Breakdown
        </h3>
        {compact && (
          <button
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="text-xs text-violet-400 hover:text-violet-300 transition-colors flex items-center gap-1"
          >
            <span aria-hidden="true">{open ? "▾" : "▸"}</span>
            {open ? "Collapse" : "Expand"}
          </button>
        )}
      </div>

      {open && (
        <div className="space-y-1 text-sm mt-1">
          <FeeRow label="Bid Fee" value={formatOptFee(fee.bid_fee)} variant="meta" compact={compact} />
          <FeeRow label="Total Charged Fee" value={formatFee(fee.total_charged_fee)} variant="accent" compact={compact} />
          <FeeRow label="Inclusion Fee" value={formatFee(fee.inclusion_fee)} variant="success" compact={compact} />
          <FeeRow label="Resource Fee" value={formatFee(fee.resource_fee)} variant="warning" compact={compact} />
          {fee.resource_fee > 0 && !compact && (
            <>
              <FeeRow
                label="Refundable Resource Fee"
                value={formatFee(fee.refundable_resource_fee)}
                sub
                variant="muted"
              />
              <FeeRow
                label="Non-Refundable Resource Fee"
                value={formatFee(fee.non_refundable_fee)}
                sub
                variant="muted"
              />
            </>
          )}
        </div>
      )}

      {!compact && fee.resource_fee > 0 && (
        <p className="mt-2 text-xs text-gray-500">
          The refundable portion ({formatFee(fee.refundable_resource_fee)}) may be partially
          returned if unused resources are reclaimed after execution.
        </p>
      )}
    </section>
  );
}

function ResourcePanel({ context, compact }: { context: TransactionContext; compact: boolean }) {
  const { resources } = context;
  const cpuPct =
    resources.cpu_instructions_limit > 0
      ? Math.min((resources.cpu_instructions_used / resources.cpu_instructions_limit) * 100, 100)
      : 0;
  const memPct =
    resources.memory_bytes_limit > 0
      ? Math.min((resources.memory_bytes_used / resources.memory_bytes_limit) * 100, 100)
      : 0;

  function barColor(pct: number): string {
    if (pct >= 90) return "bg-red-500";
    if (pct >= 70) return "bg-yellow-400";
    return "bg-green-500";
  }

  function UsageBar({ label, used, limit, pct }: { label: string; used: number; limit: number; pct: number }) {
    return (
      <div>
        <div className="flex justify-between text-xs text-gray-400 mb-1">
          <span>{label}</span>
          <span>
            {compact
              ? `${pct.toFixed(0)}%`
              : `${used.toLocaleString()} / ${limit.toLocaleString()} (${pct.toFixed(0)}%)`}
          </span>
        </div>
        <div
          className={`w-full rounded bg-gray-700 ${compact ? "h-1.5" : "h-2"}`}
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`${label} usage`}
        >
          <div className={`${compact ? "h-1.5" : "h-2"} rounded ${barColor(pct)}`} style={{ width: `${pct}%` }} />
        </div>
      </div>
    );
  }

  return (
    <section aria-labelledby="resource-usage-heading">
      <h3
        id="resource-usage-heading"
        className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-2"
      >
        Resource Usage
      </h3>
      <div className={compact ? "space-y-1.5" : "space-y-3"}>
        <UsageBar
          label="CPU Instructions"
          used={resources.cpu_instructions_used}
          limit={resources.cpu_instructions_limit}
          pct={cpuPct}
        />
        <UsageBar
          label="Memory"
          used={resources.memory_bytes_used}
          limit={resources.memory_bytes_limit}
          pct={memPct}
        />
      </div>
    </section>
  );
}

export default function ContextSummary({ context }: Props) {
  const { density } = useDensityStore();
  const compact = density === "compact";

  return (
    <div className={`rounded-lg border border-gray-700 bg-gray-900 text-sm ${compact ? "p-3 space-y-3" : "p-4 space-y-6"}`}>
      <section aria-labelledby="tx-summary-heading">
        <h3
          id="tx-summary-heading"
          className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-2"
        >
          Transaction Summary
        </h3>
        <div className={compact ? "space-y-0.5" : "space-y-1"}>
          <div className="flex justify-between">
            <span className="text-gray-400">TX Hash</span>
            <span className="font-mono text-xs text-gray-200 truncate max-w-[60%]">
              {context.tx_hash}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-400">Ledger</span>
            <span className="text-gray-200">{context.ledger_sequence}</span>
          </div>
          {context.function_name && (
            <div className="flex justify-between">
              <span className="text-gray-400">Function</span>
              <span className="font-mono text-xs text-gray-200">{context.function_name}</span>
            </div>
          )}
        </div>
      </section>

      <FeeBreakdownPanel fee={context.fee} compact={compact} />
      <ResourcePanel context={context} compact={compact} />
    </div>
  );
}
