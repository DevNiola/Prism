"use client";

import { useState, useEffect, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import {
  Header,
  Footer,
  DecodeForm,
  ErrorCard,
  ContractErrorView,
} from "@/components";
import XdrViewer from "@/components/shared/XdrViewer";
import GlossaryText from "@/components/shared/GlossaryText";
import { stellarXdrTypes, type StellarXdrType } from "@/lib/wasm";
import Button from "@/components/shared/Button";
import PrintHeader from "@/components/shared/PrintHeader";
import PrintButton from "@/components/shared/PrintButton";
import LiveAnnouncer from "@/components/shared/LiveAnnouncer";
import type { DiagnosticReport } from "@/lib/types";
import { useSessionStore } from "@/store/session";
import { useNetworkStore } from "@/store/network";
import { useJobAnnouncer } from "@/hooks/useJobAnnouncer";
import { useOnboardingStore } from "@/store/onboarding";
import EmptyState from "@/components/shared/EmptyState";

function DecodePageContent() {
  const [activeTab, setActiveTab] = useState<"diagnose" | "lookup">("diagnose");
  const [report, setReport] = useState<DiagnosticReport | null>(null);

  const { addToHistory, history } = useSessionStore();
  const { network } = useNetworkStore();
  const { complete } = useOnboardingStore();

  const searchParams = useSearchParams();
  const txHashParam = searchParams.get("txHash");

  const {
    message: announcement,
    priority: announcePriority,
    announceStarted,
    announceCompleted,
    announceFailed,
  } = useJobAnnouncer();

  // If the user navigated here from the history list, pre-load the last matching report
  useEffect(() => {
    if (txHashParam) {
      const entry = history.find((h) => h.txHash === txHashParam);
      if (entry) {
        setReport(entry.report);
      }
    }
    // Only run on initial mount / txHashParam change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [txHashParam]);

  function handleDecode(decoded: DiagnosticReport | null) {
    setReport(decoded);
    if (decoded) {
      announceCompleted("Decode");
      // Use the txHash from the URL param if present; otherwise generate a placeholder key
      const txHash =
        txHashParam ??
        `${decoded.error_category.toLowerCase()}-${decoded.error_code}-${Date.now()}`;
      addToHistory(txHash, network, decoded);
    } else {
      announceFailed("Decode");
    }
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col selection:bg-violet-500/30 selection:text-violet-200">
      <style>{`
        @media print {
          body { background: white !important; color: black !important; }
          header, footer, nav, [data-no-print] { display: none !important; }
          #prism-report {
            max-width: 100% !important;
            border: none !important;
            box-shadow: none !important;
            color: black !important;
            background: white !important;
          }
          .text-slate-300, .text-slate-400, .text-slate-500 { color: #333 !important; }
          .text-violet-400 { color: #6d28d9 !important; }
          .text-red-400 { color: #dc2626 !important; }
          .text-emerald-400 { color: #059669 !important; }
          .bg-slate-900, .bg-slate-950 { background: white !important; }
          .border-slate-800 { border-color: #e5e7eb !important; }
        }
      `}</style>
      <Header />

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 py-8 md:py-12">
        <PrintHeader title="Diagnostic Report" hash={txHashParam ?? undefined} />
        <div className="text-center mb-10">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-violet-950/40 border border-violet-800/40 text-violet-300 text-xs font-medium mb-4 animate-pulse">
            <span>🔬</span> Soroban Transaction Debugger
          </div>
          <h1 className="text-3xl md:text-5xl font-extrabold tracking-tight bg-gradient-to-r from-slate-100 via-violet-200 to-violet-400 bg-clip-text text-transparent mb-4">
            Decode Transaction Errors
          </h1>
          <p className="text-slate-400 max-w-xl mx-auto text-base md:text-lg">
            Diagnose cryptic Soroban execution failures, map raw error codes,
            and find suggested remedies instantly.
          </p>
          <p className="mt-2 text-xs text-slate-500 max-w-xl mx-auto">
            <GlossaryText text="Terms like budget, footprint, auth entries, and ScVal are underlined — hover or focus them to read their glossary definition." />
          </p>
        </div>
        {report && <div className="flex justify-end max-w-5xl mx-auto px-4 mb-2 no-print"><PrintButton /></div>}

        {/* Tabs */}
        <div className="flex justify-center border-b border-slate-800 mb-8 max-w-md mx-auto">
          <button
            onClick={() => setActiveTab("diagnose")}
            className={`flex-1 pb-3 text-sm font-semibold transition-all focus:outline-none border-b-2 ${
              activeTab === "diagnose"
                ? "text-violet-400 border-violet-500"
                : "text-slate-500 border-transparent hover:text-slate-300"
            }`}
          >
            🔍 Diagnose Error
          </button>
          <button
            onClick={() => setActiveTab("lookup")}
            className={`flex-1 pb-3 text-sm font-semibold transition-all focus:outline-none border-b-2 ${
              activeTab === "lookup"
                ? "text-violet-400 border-violet-500"
                : "text-slate-500 border-transparent hover:text-slate-300"
            }`}
          >
            📋 Contract Error Reference
          </button>
        </div>

        {/* Tab content */}
        <div className="transition-all duration-300">
          {activeTab === "diagnose" ? (
            <div className="space-y-6">
              <DecodeForm onDecode={handleDecode} />
              {!report && <EmptyState page="decode" icon="🔍" />}
              {report && (
                <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
                  <ErrorCard report={report} network={network} />
                </div>
              )}
            </div>
          ) : (
            <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
              <ContractErrorView />
            </div>
          )}
        </div>
      </main>

      <Footer />
    </div>
  );
}

export default function DecodePage() {
  return (
    <Suspense>
      <DecodePageContent />
    </Suspense>
  );
}
