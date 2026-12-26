import { create } from "zustand";
import { persist } from "zustand/middleware";

interface ComparisonState {
  leftId: string | null;
  rightId: string | null;
  setLeft: (id: string | null) => void;
  setRight: (id: string | null) => void;
  swap: () => void;
}

export const useComparisonStore = create<ComparisonState>()(
  persist(
    (set) => ({
      leftId: null,
      rightId: null,
      setLeft: (id) => set({ leftId: id }),
      setRight: (id) => set({ rightId: id }),
      swap: () => set((s) => ({ leftId: s.rightId, rightId: s.leftId })),
    }),
    { name: "prism-comparison" }
  )
);
