import { create } from "zustand";
import { persist } from "zustand/middleware";

export type ColorPalette = "default" | "colorblind";

interface AccessibilityState {
  palette: ColorPalette;
  setPalette: (p: ColorPalette) => void;
  togglePalette: () => void;
}

export const useAccessibilityStore = create<AccessibilityState>()(
  persist(
    (set) => ({
      palette: "default",
      setPalette: (palette) => set({ palette }),
      togglePalette: () =>
        set((s) => ({
          palette: s.palette === "default" ? "colorblind" : "default",
        })),
    }),
    { name: "prism-accessibility" }
  )
);
