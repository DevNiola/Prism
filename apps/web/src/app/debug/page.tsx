import WhatIfEditor from "@/components/debug/WhatIfEditor";
import StepControls from "@/components/debug/StepControls";

export default function DebugPage() {
  return (
    <main className="min-h-screen bg-slate-950 px-4 py-8 text-slate-200">
      <div className="mx-auto max-w-5xl space-y-6">
        {/* Page header */}
        <div>
          <h1 className="text-2xl font-bold text-violet-400">
            Interactive Debugger
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Replay and modify transaction arguments to explore what-if scenarios.
          </p>
        </div>

        {/* Step controls toolbar */}
        <StepControls />

        {/* Main content — editor alongside a placeholder for the trace/state panel */}
        <div className="grid gap-6 lg:grid-cols-2">
          {/* What-If editor */}
          <WhatIfEditor />

          {/* Placeholder for trace / state output */}
          <div className="flex flex-col gap-4 rounded-xl border border-slate-800 bg-slate-900 px-5 py-4">
            <h2 className="font-semibold text-violet-400">Execution Preview</h2>
            <p className="text-xs text-slate-500">
              Modify arguments on the left and replay the transaction to see how
              execution changes.
            </p>
            <div className="flex-1 rounded-lg border border-slate-800 bg-slate-950 p-4 text-xs text-slate-600">
              No replay result yet. Set arguments and trigger a replay.
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
