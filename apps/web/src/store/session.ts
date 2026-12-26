import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { DiagnosticReport } from "@/lib/types";
import type { Network } from "@/lib/types";

const MAX_HISTORY = 50;
const COALESCE_MS = 300;

export interface HistoryEntry {
  id: string;
  txHash: string;
  network: Network;
  timestamp: number;
  errorName: string;
  errorCategory: string;
  report: DiagnosticReport;
}

export interface WhatIfSnapshot {
  args: string[];
  network: Network;
  timestamp: number;
}

interface SessionState {
  // ── existing state ──────────────────────────────────────────────────────
  txHash: string | null;
  report: DiagnosticReport | null;
  history: HistoryEntry[];
  setTxHash: (hash: string) => void;
  setReport: (report: DiagnosticReport) => void;
  addToHistory: (
    txHash: string,
    network: Network,
    report: DiagnosticReport
  ) => void;
  clearHistory: () => void;
  clear: () => void;

  // ── what-if state ────────────────────────────────────────────────────────
  whatIfArgs: string[];
  whatIfNetwork: Network;
  undoStack: WhatIfSnapshot[];
  redoStack: WhatIfSnapshot[];
  canUndo: boolean;
  canRedo: boolean;

  setWhatIfArgs: (args: string[], network: Network) => void;
  undo: () => void;
  redo: () => void;
  resetWhatIf: () => void;
}

export const useSessionStore = create<SessionState>()(
  persist(
    (set) => ({
      // ── existing state ───────────────────────────────────────────────────
      txHash: null,
      report: null,
      history: [],

      setTxHash: (hash) => set({ txHash: hash }),

      setReport: (report) => set({ report }),

      addToHistory: (txHash, network, report) =>
        set((state) => {
          const entry: HistoryEntry = {
            id: `${txHash}-${Date.now()}`,
            txHash,
            network,
            timestamp: Date.now(),
            errorName: report.error_name,
            errorCategory: report.error_category,
            report,
          };
          const filtered = state.history.filter((h) => h.txHash !== txHash);
          const updated = [entry, ...filtered].slice(0, 10);
          return { history: updated };
        }),

      clearHistory: () => set({ history: [] }),

      clear: () => set({ txHash: null, report: null }),

      // ── what-if state ────────────────────────────────────────────────────
      whatIfArgs: [],
      whatIfNetwork: "mainnet",
      undoStack: [],
      redoStack: [],
      canUndo: false,
      canRedo: false,

      setWhatIfArgs: (args, network) =>
        set((state) => {
          const now = Date.now();
          const snapshot: WhatIfSnapshot = {
            args: state.whatIfArgs,
            network: state.whatIfNetwork,
            timestamp: now,
          };

          let newUndoStack = [...state.undoStack];

          // Coalesce: if the last pushed snapshot is within COALESCE_MS, replace it
          const last = newUndoStack[newUndoStack.length - 1];
          if (last && now - last.timestamp < COALESCE_MS) {
            newUndoStack[newUndoStack.length - 1] = snapshot;
          } else {
            newUndoStack.push(snapshot);
            if (newUndoStack.length > MAX_HISTORY) {
              newUndoStack = newUndoStack.slice(newUndoStack.length - MAX_HISTORY);
            }
          }

          return {
            whatIfArgs: args,
            whatIfNetwork: network,
            undoStack: newUndoStack,
            redoStack: [],
            canUndo: newUndoStack.length > 0,
            canRedo: false,
          };
        }),

      undo: () =>
        set((state) => {
          if (state.undoStack.length === 0) return {};

          const newUndoStack = [...state.undoStack];
          const previous = newUndoStack.pop()!;

          const currentSnapshot: WhatIfSnapshot = {
            args: state.whatIfArgs,
            network: state.whatIfNetwork,
            timestamp: Date.now(),
          };
          const newRedoStack = [...state.redoStack, currentSnapshot];

          return {
            whatIfArgs: previous.args,
            whatIfNetwork: previous.network,
            undoStack: newUndoStack,
            redoStack: newRedoStack,
            canUndo: newUndoStack.length > 0,
            canRedo: true,
          };
        }),

      redo: () =>
        set((state) => {
          if (state.redoStack.length === 0) return {};

          const newRedoStack = [...state.redoStack];
          const next = newRedoStack.pop()!;

          const currentSnapshot: WhatIfSnapshot = {
            args: state.whatIfArgs,
            network: state.whatIfNetwork,
            timestamp: Date.now(),
          };
          let newUndoStack = [...state.undoStack, currentSnapshot];
          if (newUndoStack.length > MAX_HISTORY) {
            newUndoStack = newUndoStack.slice(newUndoStack.length - MAX_HISTORY);
          }

          return {
            whatIfArgs: next.args,
            whatIfNetwork: next.network,
            undoStack: newUndoStack,
            redoStack: newRedoStack,
            canUndo: true,
            canRedo: newRedoStack.length > 0,
          };
        }),

      resetWhatIf: () =>
        set({
          whatIfArgs: [],
          whatIfNetwork: "mainnet",
          undoStack: [],
          redoStack: [],
          canUndo: false,
          canRedo: false,
        }),
    }),
    {
      name: "prism-session",
      // Only persist history; keep what-if state and undo/redo stacks in memory
      partialize: (state) => ({ history: state.history }),
    }
  )
);
