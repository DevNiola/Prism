"use client";

<<<<<<< Updated upstream
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import EmptyState from "@/components/shared/EmptyState";
import { Breadcrumbs } from "@/components/shared/Breadcrumbs";

export default function DebugPage() {
  return (
    <Suspense fallback={null}>
      <DebugPageContent />
    </Suspense>
  );
}

function DebugPageContent() {
  const searchParams = useSearchParams();
  const network = searchParams.get("network") || "testnet";
  const txHash = searchParams.get("txHash") || "No Transaction";
  const fnName = searchParams.get("function") || "invocation";
  const currentStep = searchParams.get("step") || "Step 0";

  const breadcrumbs = [
    { label: "Home", href: "/" },
    { label: network.toUpperCase(), href: `/trace?network=${network}` },
    {
      label: txHash.length > 12 ? `${txHash.slice(0, 6)}...${txHash.slice(-4)}` : txHash,
      href: `/trace?txHash=${txHash}&network=${network}`,
    },
    { label: fnName, href: `/debug?txHash=${txHash}&network=${network}&function=${fnName}` },
    { label: currentStep, current: true },
  ];

  return (
    <main className="container mx-auto px-4 sm:px-6 py-6 max-w-full overflow-x-hidden">
      <h1 className="mb-2 text-2xl sm:text-3xl font-bold">Interactive Debugger</h1>
      <EmptyState
        title="Start with an execution trace"
        description="Load a transaction in Trace to inspect its execution steps and state changes."
        illustration={
          <svg viewBox="0 0 160 112" className="h-28 w-40" fill="none">
            <rect x="25" y="20" width="110" height="72" rx="7" stroke="currentColor" strokeWidth="2" />
            <path d="M25 38h110" stroke="currentColor" strokeWidth="2" />
            <circle cx="37" cy="29" r="2" fill="#fb7185" />
            <circle cx="45" cy="29" r="2" fill="#fbbf24" />
            <circle cx="53" cy="29" r="2" fill="#34d399" />
            <path d="m43 55 8 6-8 6M58 67h17" stroke="#34d399" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" />
            <path d="M89 53h27M89 63h19M89 73h23" stroke="currentColor" strokeLinecap="round" strokeWidth="2" opacity=".4" />
          </svg>
        }
        action={
          <a
            href="/trace"
            className="inline-flex rounded-md border border-emerald-600/50 px-4 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-50"
          >
            Open Execution Trace
          </a>
        }
      />
    </main>
=======
import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import Breadcrumbs from "@/components/shared/Breadcrumbs";
import { useDebugNavigationStore } from "@/store/debugNavigation";
import { Header, Footer } from "@/components";

// Demo frames for the interactive debug session
const DEMO_FRAMES = [
  { id: "frame-0", label: "Frame 0 — Contract init",   detail: "Initializing contract storage entries." },
  { id: "frame-1", label: "Frame 1 — Auth check",      detail: "Verifying caller authorization." },
  { id: "frame-2", label: "Frame 2 — Storage read",    detail: "Reading balance from persistent storage." },
  { id: "frame-3", label: "Frame 3 — Computation",     detail: "Performing fee calculation." },
  { id: "frame-4", label: "Frame 4 — Storage write",   detail: "Writing updated balance to storage." },
];

function DebugPageContent() {
  const { push, currentState, canGoBack, canGoForward, back, forward, clear } =
    useDebugNavigationStore();
  const searchParams = useSearchParams();

  // Deep-link support: ?frame=N&diff=key
  useEffect(() => {
    const frameParam = searchParams.get("frame");
    const diffParam = searchParams.get("diff");
    if (frameParam !== null) {
      const idx = parseInt(frameParam, 10);
      const frame = DEMO_FRAMES[idx];
      if (frame) {
        push({ label: frame.label, frameIndex: idx });
      }
    } else if (diffParam) {
      push({ label: `Diff: ${diffParam}`, diffKey: diffParam });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Alt+← / Alt+→ keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.altKey && e.key === "ArrowLeft")  { e.preventDefault(); back(); }
      if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); forward(); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [back, forward]);

  function selectFrame(idx: number) {
    const frame = DEMO_FRAMES[idx];
    // Update URL for deep-linking
    const url = new URL(window.location.href);
    url.searchParams.set("frame", String(idx));
    url.searchParams.delete("diff");
    window.history.pushState({}, "", url.toString());
    push({ label: frame.label, frameIndex: idx });
  }

  function openDiff(key: string) {
    const url = new URL(window.location.href);
    url.searchParams.set("diff", key);
    url.searchParams.delete("frame");
    window.history.pushState({}, "", url.toString());
    push({ label: `Diff: ${key}`, diffKey: key });
  }

  const activeFrame = currentState?.frameIndex !== undefined
    ? DEMO_FRAMES[currentState.frameIndex]
    : null;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <Header />
      <main className="flex-1 max-w-5xl w-full mx-auto px-4 py-8">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-3xl font-bold mb-2">Interactive Debugger</h1>
            <Breadcrumbs staticCrumbs={[{ label: "Debug" }]} />
          </div>
          <button
            onClick={clear}
            className="text-xs text-slate-500 hover:text-red-400 transition-colors px-3 py-1 rounded border border-slate-800 hover:border-red-800"
          >
            Clear history
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {/* Frame list */}
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
            <h2 className="text-sm font-bold text-slate-400 uppercase tracking-wider mb-3">
              Execution Frames
            </h2>
            <ul className="space-y-2">
              {DEMO_FRAMES.map((frame, idx) => (
                <li key={frame.id}>
                  <button
                    onClick={() => selectFrame(idx)}
                    className={`w-full text-left px-3 py-2 rounded-lg text-sm transition-colors ${
                      currentState?.frameIndex === idx
                        ? "bg-violet-600/20 text-violet-300 border border-violet-700/40"
                        : "hover:bg-slate-800 text-slate-300"
                    }`}
                    aria-pressed={currentState?.frameIndex === idx}
                  >
                    {frame.label}
                  </button>
                </li>
              ))}
            </ul>
          </div>

          {/* Frame detail + diff links */}
          <div className="md:col-span-2 space-y-4">
            {activeFrame ? (
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
                <h2 className="text-lg font-semibold text-slate-100 mb-2">{activeFrame.label}</h2>
                <p className="text-slate-400 text-sm mb-4">{activeFrame.detail}</p>
                <div className="flex gap-2 flex-wrap">
                  {["storage", "auth", "events"].map((key) => (
                    <button
                      key={key}
                      onClick={() => openDiff(key)}
                      className={`text-xs px-3 py-1.5 rounded border transition-colors ${
                        currentState?.diffKey === key
                          ? "bg-violet-600/20 border-violet-700/40 text-violet-300"
                          : "border-slate-700 text-slate-400 hover:border-violet-700/40 hover:text-violet-300"
                      }`}
                    >
                      View {key} diff
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 text-slate-500 text-sm">
                Select a frame to inspect its state.
              </div>
            )}

            {currentState?.diffKey && (
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
                <h3 className="text-sm font-bold text-slate-400 uppercase tracking-wider mb-2">
                  {currentState.diffKey} diff
                </h3>
                <pre className="text-xs text-slate-300 font-mono bg-slate-950 rounded p-3 border border-slate-800">
                  {`- before_${currentState.diffKey}: "0x..."\n+ after_${currentState.diffKey}:  "0x..."`}
                </pre>
              </div>
            )}
          </div>
        </div>

        {/* Navigation hint */}
        <div className="mt-6 text-xs text-slate-600 flex gap-4">
          <span><kbd className="bg-slate-800 border border-slate-700 rounded px-1 text-slate-400">Alt+←</kbd> Back</span>
          <span><kbd className="bg-slate-800 border border-slate-700 rounded px-1 text-slate-400">Alt+→</kbd> Forward</span>
        </div>
      </main>
      <Footer />
    </div>
  );
}

export default function DebugPage() {
  return (
    <Suspense>
      <DebugPageContent />
    </Suspense>
>>>>>>> Stashed changes
  );
}
