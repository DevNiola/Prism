import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  breakpointsStorageKey,
  collectionsStorageKey,
  useBreakpointsStore,
} from "@/store/breakpoints";
import BreakpointManager from "@/components/debug/BreakpointManager";
import { ToastProvider } from "@/components/shared/Toast";

describe("Breakpoints persistence & named collections store", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useBreakpointsStore.getState().setScope("__default__", "testnet");
  });

  it("persists breakpoints to localStorage scoped by contractId + network and survives reload", () => {
    const store = useBreakpointsStore.getState();
    store.setScope("C_CONTRACT_A", "testnet");
    store.addBreakpoint({
      contract: "C_CONTRACT_A",
      function: "swap",
      label: "swap — line 19",
      enabled: true,
    });

    // Verify stored under contract + network key
    const raw = window.localStorage.getItem(
      breakpointsStorageKey("C_CONTRACT_A", "testnet"),
    );
    expect(raw).toBeTruthy();

    // Switch to another network for the same contract -> isolated empty list
    useBreakpointsStore.getState().setScope("C_CONTRACT_A", "mainnet");
    expect(useBreakpointsStore.getState().breakpoints).toHaveLength(0);

    // Switch to another contract on testnet -> isolated empty list
    useBreakpointsStore.getState().setScope("C_CONTRACT_B", "testnet");
    expect(useBreakpointsStore.getState().breakpoints).toHaveLength(0);

    // Simulate reload back to C_CONTRACT_A on testnet -> original breakpoint survives
    useBreakpointsStore.getState().setScope("C_CONTRACT_A", "testnet");
    const restored = useBreakpointsStore.getState().breakpoints;
    expect(restored).toHaveLength(1);
    expect(restored[0].function).toBe("swap");
    expect(restored[0].enabled).toBe(true);
  });

  it("saves, loads, and tracks unsaved changes for named collections", () => {
    useBreakpointsStore.getState().setScope("C_TOKEN", "testnet");
    useBreakpointsStore.getState().addBreakpoint({
      contract: "C_TOKEN",
      function: "transfer",
      label: "transfer",
      enabled: true,
    });
    expect(useBreakpointsStore.getState().hasUnsavedChanges).toBe(true);

    // Save collection clears unsaved flag
    const saveRes = useBreakpointsStore.getState().saveCollection("Auth Flow");
    expect(saveRes.overwritten).toBe(false);
    expect(useBreakpointsStore.getState().activeCollectionName).toBe("Auth Flow");
    expect(useBreakpointsStore.getState().hasUnsavedChanges).toBe(false);

    // Modifying breakpoints marks unsaved changes
    useBreakpointsStore.getState().addBreakpoint({
      contract: "C_TOKEN",
      function: "burn",
      label: "burn",
      enabled: true,
    });
    expect(useBreakpointsStore.getState().hasUnsavedChanges).toBe(true);

    // Loading the saved collection restores the 1-breakpoint set and clears dirty state
    expect(useBreakpointsStore.getState().loadCollection("Auth Flow")).toBe(true);
    expect(useBreakpointsStore.getState().breakpoints).toHaveLength(1);
    expect(useBreakpointsStore.getState().breakpoints[0].function).toBe("transfer");
    expect(useBreakpointsStore.getState().hasUnsavedChanges).toBe(false);
  });

  it("round-trips named collections via JSON export and import", () => {
    useBreakpointsStore.getState().setScope("C_POOL", "mainnet");
    useBreakpointsStore.getState().addBreakpoint({
      contract: "C_POOL",
      function: "deposit",
      label: "deposit",
      enabled: true,
    });
    useBreakpointsStore.getState().saveCollection("Liquidity Checks");

    const exported = useBreakpointsStore.getState().exportCollectionsJson();

    // Clear storage and reset scope
    window.localStorage.clear();
    useBreakpointsStore.getState().setScope("C_POOL", "mainnet");
    expect(useBreakpointsStore.getState().collections).toHaveLength(0);

    // Import exported JSON
    const result = useBreakpointsStore
      .getState()
      .importCollectionsJson(exported, "replace");
    expect(result.importedCount).toBe(1);
    expect(result.activeLoaded).toBe(true);

    const restoredCols = useBreakpointsStore.getState().collections;
    expect(restoredCols).toHaveLength(1);
    expect(restoredCols[0].name).toBe("Liquidity Checks");
    expect(restoredCols[0].breakpoints[0].function).toBe("deposit");
  });

  it("discards corrupt storage entries safely and falls back to defaults with warning", () => {
    const bpKey = breakpointsStorageKey("__default__", "testnet");
    const colKey = collectionsStorageKey("__default__", "testnet");
    window.localStorage.setItem(bpKey, "{not-valid-json");
    window.localStorage.setItem(colKey, JSON.stringify([{ bad: true }]));

    const loaded = useBreakpointsStore.getState().setScope("__default__", "testnet");
    expect(loaded.corrupted).toBe(true);
    expect(loaded.warning).toBeTruthy();
    // Fell back to starter defaults
    expect(useBreakpointsStore.getState().breakpoints.length).toBeGreaterThan(0);
    // Corrupt collection entry was discarded
    expect(useBreakpointsStore.getState().collections).toHaveLength(0);
  });
});

describe("BreakpointManager UI — overwrite confirmation & corrupt storage toast", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useBreakpointsStore.getState().setScope("C_UI_TEST", "testnet");
  });

  it("shows a toast warning when corrupt localStorage falls back to defaults", () => {
    window.localStorage.setItem(
      breakpointsStorageKey("C_CORRUPT", "testnet"),
      "corrupted-payload!!!",
    );

    render(
      <ToastProvider>
        <BreakpointManager contractId="C_CORRUPT" network="testnet" />
      </ToastProvider>,
    );

    const alertToast = screen.getByRole("alert");
    expect(alertToast.textContent).toMatch(/corrupt/i);
  });

  it("shows unsaved-changes badge and confirm dialog before overwriting an existing collection", () => {
    render(
      <ToastProvider>
        <BreakpointManager contractId="C_UI_TEST" network="testnet" />
      </ToastProvider>,
    );

    // Open manager dialog
    fireEvent.click(screen.getByRole("button", { name: /manage breakpoints/i }));

    // Add a breakpoint -> unsaved badge appears
    fireEvent.change(screen.getByPlaceholderText("function name or location"), {
      target: { value: "mint" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByTestId("unsaved-changes-badge")).toBeTruthy();

    // Save collection "Mint Set"
    fireEvent.change(screen.getByLabelText("Collection name"), {
      target: { value: "Mint Set" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save collection" }));
    expect(screen.queryByTestId("unsaved-changes-badge")).toBeNull();

    // Add another breakpoint and attempt to overwrite "Mint Set"
    fireEvent.change(screen.getByPlaceholderText("function name or location"), {
      target: { value: "burn" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    fireEvent.change(screen.getByLabelText("Collection name"), {
      target: { value: "Mint Set" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save collection" }));

    // Confirm overwrite alertdialog appears
    const confirmDialog = screen.getByRole("alertdialog", {
      name: "Confirm overwrite",
    });
    expect(confirmDialog.textContent).toContain('Overwrite existing collection "Mint Set"');

    // Confirm overwrite saves updated 2-breakpoint collection
    fireEvent.click(screen.getByRole("button", { name: "Confirm overwrite" }));
    const saved = useBreakpointsStore
      .getState()
      .collections.find((c) => c.name === "Mint Set");
    expect(saved?.breakpoints).toHaveLength(2);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
