import { create } from "zustand";

export interface InspectionState {
  id: string;
  label: string;              // human-readable: e.g. "Frame 3" or "Diff: storage"
  frameIndex?: number;
  diffKey?: string;
  timestamp: number;
}

interface DebugNavigationState {
  history: InspectionState[];
  cursor: number;             // index into history (0 = most recent)
  currentState: InspectionState | null;

  push: (state: Omit<InspectionState, "id" | "timestamp">) => void;
  back: () => void;
  forward: () => void;
  canGoBack: boolean;
  canGoForward: boolean;
  clear: () => void;
}

export const useDebugNavigationStore = create<DebugNavigationState>((set, get) => ({
  history: [],
  cursor: -1,
  currentState: null,
  canGoBack: false,
  canGoForward: false,

  push: (stateInput) => {
    const newState: InspectionState = {
      ...stateInput,
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      timestamp: Date.now(),
    };
    set((s) => {
      // Truncate forward history when pushing a new state
      const truncated = s.history.slice(0, s.cursor + 1);
      const updated = [...truncated, newState];
      const newCursor = updated.length - 1;
      return {
        history: updated,
        cursor: newCursor,
        currentState: newState,
        canGoBack: newCursor > 0,
        canGoForward: false,
      };
    });
  },

  back: () => {
    set((s) => {
      if (s.cursor <= 0) return s;
      const newCursor = s.cursor - 1;
      return {
        cursor: newCursor,
        currentState: s.history[newCursor],
        canGoBack: newCursor > 0,
        canGoForward: true,
      };
    });
  },

  forward: () => {
    set((s) => {
      if (s.cursor >= s.history.length - 1) return s;
      const newCursor = s.cursor + 1;
      return {
        cursor: newCursor,
        currentState: s.history[newCursor],
        canGoBack: true,
        canGoForward: newCursor < s.history.length - 1,
      };
    });
  },

  clear: () => set({ history: [], cursor: -1, currentState: null, canGoBack: false, canGoForward: false }),
}));
