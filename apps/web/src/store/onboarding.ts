import { create } from "zustand";
import { persist } from "zustand/middleware";

export type ChecklistItem =
  | "decode_tx"
  | "open_trace"
  | "set_breakpoint"
  | "run_whatif";

export const CHECKLIST_COPY: Record<ChecklistItem, { label: string; description: string }> = {
  decode_tx: {
    label: "Decode a transaction",
    description: "Paste a transaction hash and run your first decode.",
  },
  open_trace: {
    label: "Open a trace",
    description: "Inspect the execution timeline of a decoded transaction.",
  },
  set_breakpoint: {
    label: "Set a breakpoint",
    description: "Pause execution at a specific instruction in the debugger.",
  },
  run_whatif: {
    label: "Run a what-if simulation",
    description: "Modify inputs and replay the transaction to explore outcomes.",
  },
};

export type NudgePage = "decode" | "trace" | "debug";

export const NUDGE_COPY: Record<NudgePage, { title: string; body: string; item: ChecklistItem }> = {
  decode: {
    title: "Decode your first transaction",
    body: "Paste any Soroban transaction hash above to get a full error breakdown with root causes and suggested fixes.",
    item: "decode_tx",
  },
  trace: {
    title: "Explore the execution trace",
    body: "The timeline below shows every instruction your transaction executed. Click any step to inspect state.",
    item: "open_trace",
  },
  debug: {
    title: "Try the interactive debugger",
    body: "Set breakpoints and step through your transaction instruction-by-instruction to find exactly where things went wrong.",
    item: "set_breakpoint",
  },
};

interface OnboardingState {
  completed: Record<ChecklistItem, boolean>;
  dismissed: boolean;
  nudgesSeen: Record<NudgePage, boolean>;
  complete: (item: ChecklistItem) => void;
  dismiss: () => void;
  markNudgeSeen: (page: NudgePage) => void;
}

export const useOnboardingStore = create<OnboardingState>()(
  persist(
    (set) => ({
      completed: {
        decode_tx: false,
        open_trace: false,
        set_breakpoint: false,
        run_whatif: false,
      },
      dismissed: false,
      nudgesSeen: {
        decode: false,
        trace: false,
        debug: false,
      },

      complete: (item) =>
        set((s) => ({
          completed: { ...s.completed, [item]: true },
        })),

      dismiss: () => set({ dismissed: true }),

      markNudgeSeen: (page) =>
        set((s) => ({
          nudgesSeen: { ...s.nudgesSeen, [page]: true },
        })),
    }),
    { name: "prism-onboarding" }
  )
);
