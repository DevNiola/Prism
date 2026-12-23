"use client";

import { useRef, useState, useEffect, useCallback } from "react";
import { useFocusRestore } from "@/hooks/useFocusRestore";
import { useToast } from "@/hooks/useToast";
import {
  DEFAULT_CONTRACT_ID,
  useBreakpointsStore,
} from "@/store/breakpoints";
import { useNetworkStore } from "@/store/network";

export interface BreakpointManagerProps {
  /**
   * Decoded contract id used as part of the storage key.
   * Defaults to "__default__" when not provided.
   */
  contractId?: string;
  /**
   * Stellar network used as part of the storage key.
   * Defaults to the active network from `useNetworkStore`.
   */
  network?: string;
  /**
   * Optional list of valid function signatures in the current trace.
   * When provided, breakpoints whose function/label does not appear in this
   * list are reconciled on mount.
   */
  traceNodes?: string[];
}

type PendingConfirmation =
  | { kind: "overwrite_collection"; name: string }
  | { kind: "load_collection"; name: string }
  | { kind: "import_overwrite"; json: string; conflictingNames: string[] };

export default function BreakpointManager({
  contractId = DEFAULT_CONTRACT_ID,
  network: networkProp,
  traceNodes,
}: BreakpointManagerProps) {
  const storeNetwork = useNetworkStore((s) => s.network);
  const effectiveNetwork = networkProp ?? storeNetwork;

  const {
    breakpoints,
    collections,
    activeCollectionName,
    hasUnsavedChanges,
    storageWarning,
    setScope,
    clearStorageWarning,
    addBreakpoint: addStoreBreakpoint,
    removeBreakpoint: removeStoreBreakpoint,
    toggleBreakpoint,
    setBreakpoints,
    clear,
    saveCollection,
    loadCollection,
    deleteCollection,
    exportCollectionsJson,
    importCollectionsJson,
  } = useBreakpointsStore();

  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [collectionName, setCollectionName] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [pendingConfirm, setPendingConfirm] =
    useState<PendingConfirmation | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // Record the trigger that opened this dialog and restore focus to it on close
  useFocusRestore(open, panelRef);

  let toast: ReturnType<typeof useToast> | null = null;
  try {
    // useToast throws if there is no ToastProvider; guard so the component
    // still works in contexts without one.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    toast = useToast();
  } catch {
    toast = null;
  }

  // Hydrate persisted breakpoints & collections when contractId or network changes
  useEffect(() => {
    const result = setScope(contractId, effectiveNetwork);
    if (traceNodes && traceNodes.length > 0) {
      const reconciled = result.breakpoints.filter(
        (bp) =>
          traceNodes.includes(bp.function) || traceNodes.includes(bp.label),
      );
      if (reconciled.length !== result.breakpoints.length) {
        setBreakpoints(reconciled);
      }
    }
    if (result.corrupted && result.warning) {
      toast?.showToast(result.warning, "error");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contractId, effectiveNetwork]);

  const handleClose = useCallback(() => {
    setOpen(false);
    setConfirmClear(false);
    setPendingConfirm(null);
  }, []);

  const handleAddBreakpoint = useCallback(() => {
    const value = input.trim();
    if (!value) return;
    const duplicate = breakpoints.some(
      (bp) => bp.function === value || bp.label === value,
    );
    if (!duplicate) {
      addStoreBreakpoint({
        contract: contractId,
        function: value,
        label: value,
        enabled: true,
      });
    }
    setInput("");
  }, [addStoreBreakpoint, breakpoints, contractId, input]);

  const handleClearAll = useCallback(() => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    clear();
    setConfirmClear(false);
    toast?.showToast("All breakpoints cleared.", "info");
  }, [clear, confirmClear, toast]);

  const handleSaveCollectionClick = useCallback(() => {
    const trimmed = collectionName.trim();
    if (!trimmed) {
      toast?.showToast("Enter a collection name first.", "error");
      return;
    }

    const exists = collections.some((c) => c.name === trimmed);
    if (exists) {
      setPendingConfirm({ kind: "overwrite_collection", name: trimmed });
      return;
    }

    saveCollection(trimmed);
    setCollectionName("");
    toast?.showToast(`Saved collection "${trimmed}".`, "success");
  }, [collectionName, collections, saveCollection, toast]);

  const handleLoadCollectionClick = useCallback(
    (name: string) => {
      if (hasUnsavedChanges) {
        setPendingConfirm({ kind: "load_collection", name });
        return;
      }
      if (loadCollection(name)) {
        toast?.showToast(`Loaded collection "${name}".`, "info");
      }
    },
    [hasUnsavedChanges, loadCollection, toast],
  );

  const handleExportJson = useCallback(() => {
    const json = exportCollectionsJson();
    try {
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `prism-breakpoints-${effectiveNetwork}-${contractId}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      // Fallback when running in environments without Blob/URL support
    }
    toast?.showToast("Exported breakpoint collections JSON.", "success");
  }, [contractId, effectiveNetwork, exportCollectionsJson, toast]);

  const handleImportSubmit = useCallback(() => {
    const trimmed = importText.trim();
    if (!trimmed) {
      toast?.showToast("Paste breakpoint collections JSON to import.", "error");
      return;
    }

    try {
      const parsed: unknown = JSON.parse(trimmed);
      const incomingNames: string[] = [];
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "collections" in parsed &&
        Array.isArray((parsed as { collections: unknown[] }).collections)
      ) {
        for (const item of (parsed as { collections: unknown[] }).collections) {
          if (
            typeof item === "object" &&
            item !== null &&
            "name" in item &&
            typeof (item as { name: unknown }).name === "string"
          ) {
            incomingNames.push((item as { name: string }).name.trim());
          }
        }
      } else if (
        typeof parsed === "object" &&
        parsed !== null &&
        "name" in parsed &&
        typeof (parsed as { name: unknown }).name === "string"
      ) {
        incomingNames.push((parsed as { name: string }).name.trim());
      }

      const existingNames = new Set(collections.map((c) => c.name));
      const conflictingNames = incomingNames.filter((n) =>
        existingNames.has(n),
      );

      if (conflictingNames.length > 0) {
        setPendingConfirm({
          kind: "import_overwrite",
          json: trimmed,
          conflictingNames,
        });
        return;
      }

      const result = importCollectionsJson(trimmed, "merge");
      setImportText("");
      setImportOpen(false);
      toast?.showToast(
        `Imported ${result.importedCount} breakpoint ${result.importedCount === 1 ? "collection" : "collections"}.`,
        "success",
      );
    } catch (err) {
      toast?.showToast(
        err instanceof Error ? err.message : "Failed to import JSON.",
        "error",
      );
    }
  }, [collections, importCollectionsJson, importText, toast]);

  const handleConfirmPending = useCallback(() => {
    if (!pendingConfirm) return;

    if (pendingConfirm.kind === "overwrite_collection") {
      saveCollection(pendingConfirm.name);
      setCollectionName("");
      toast?.showToast(
        `Overwrote collection "${pendingConfirm.name}".`,
        "success",
      );
    } else if (pendingConfirm.kind === "load_collection") {
      if (loadCollection(pendingConfirm.name)) {
        toast?.showToast(
          `Loaded collection "${pendingConfirm.name}".`,
          "info",
        );
      }
    } else if (pendingConfirm.kind === "import_overwrite") {
      try {
        const result = importCollectionsJson(pendingConfirm.json, "merge");
        setImportText("");
        setImportOpen(false);
        toast?.showToast(
          `Imported ${result.importedCount} breakpoint ${result.importedCount === 1 ? "collection" : "collections"}.`,
          "success",
        );
      } catch (err) {
        toast?.showToast(
          err instanceof Error ? err.message : "Failed to import JSON.",
          "error",
        );
      }
    }

    setPendingConfirm(null);
  }, [
    importCollectionsJson,
    loadCollection,
    pendingConfirm,
    saveCollection,
    toast,
  ]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
      >
        <span>Manage Breakpoints</span>
        {hasUnsavedChanges && (
          <span
            data-testid="unsaved-breakpoints-dot"
            title="Unsaved breakpoint changes"
            className="inline-block h-2 w-2 rounded-full bg-amber-300"
          />
        )}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={handleClose}
        >
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label="Breakpoint Manager"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                if (pendingConfirm) {
                  setPendingConfirm(null);
                } else {
                  handleClose();
                }
              }
            }}
            className="bg-white text-gray-900 rounded-xl shadow-xl w-full max-w-xl max-h-[90vh] overflow-y-auto p-6 outline-none"
          >
            {/* Header with scope & unsaved-changes badge */}
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h3 className="text-lg font-semibold">Breakpoints</h3>
                <p className="text-xs text-gray-500 font-mono">
                  Scope: {effectiveNetwork} / {contractId}
                  {activeCollectionName ? ` · Collection: ${activeCollectionName}` : ""}
                </p>
              </div>
              {hasUnsavedChanges && (
                <span
                  data-testid="unsaved-changes-badge"
                  className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800 border border-amber-300"
                >
                  Unsaved changes
                </span>
              )}
            </div>

            {storageWarning && (
              <div
                role="alert"
                className="mb-3 flex items-start justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
              >
                <span>{storageWarning}</span>
                <button
                  type="button"
                  onClick={clearStorageWarning}
                  aria-label="Dismiss storage warning"
                  className="font-semibold"
                >
                  ×
                </button>
              </div>
            )}

            {/* Add breakpoint input */}
            <div className="flex gap-2 mb-4">
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddBreakpoint();
                  }
                }}
                placeholder="function name or location"
                className="flex-1 border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              />
              <button
                type="button"
                onClick={handleAddBreakpoint}
                className="px-3 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700"
              >
                Add
              </button>
            </div>

            {/* Active breakpoints list */}
            <ul className="space-y-2 max-h-48 overflow-auto mb-4">
              {breakpoints.length === 0 && (
                <li className="text-sm text-gray-500">No breakpoints set.</li>
              )}
              {breakpoints.map((bp) => (
                <li
                  key={bp.id}
                  className="flex items-center justify-between border border-gray-200 rounded-lg px-3 py-2"
                >
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bp.enabled}
                      onChange={() => toggleBreakpoint(bp.id)}
                      aria-label={`Toggle breakpoint ${bp.label}`}
                    />
                    <span
                      className={`font-mono text-sm ${
                        bp.enabled ? "text-gray-900" : "text-gray-400 line-through"
                      }`}
                    >
                      {bp.label}
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={() => removeStoreBreakpoint(bp.id)}
                    className="text-sm text-red-600 hover:text-red-700"
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>

            {/* Named collections section */}
            <div className="border-t border-gray-200 pt-4 mb-4">
              <div className="flex items-center justify-between mb-2">
                <h4 className="text-sm font-semibold text-gray-800">
                  Named Collections
                </h4>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleExportJson}
                    className="px-2.5 py-1 text-xs border border-gray-300 rounded-md hover:bg-gray-100"
                  >
                    Export JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportOpen((prev) => !prev)}
                    className="px-2.5 py-1 text-xs border border-gray-300 rounded-md hover:bg-gray-100"
                  >
                    {importOpen ? "Hide Import" : "Import JSON"}
                  </button>
                </div>
              </div>

              {/* Save collection form */}
              <div className="flex gap-2 mb-3">
                <input
                  value={collectionName}
                  onChange={(e) => setCollectionName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleSaveCollectionClick();
                    }
                  }}
                  placeholder="Collection name (e.g. Auth Debugging)"
                  aria-label="Collection name"
                  className="flex-1 border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
                <button
                  type="button"
                  onClick={handleSaveCollectionClick}
                  className="px-3 py-1.5 text-sm bg-gray-900 text-white rounded-lg hover:bg-gray-800"
                >
                  Save collection
                </button>
              </div>

              {/* Saved collections list */}
              {collections.length === 0 ? (
                <p className="text-xs text-gray-500">
                  No saved collections for this contract and network.
                </p>
              ) : (
                <ul className="space-y-1.5 max-h-36 overflow-auto">
                  {collections.map((col) => (
                    <li
                      key={col.name}
                      className={`flex items-center justify-between rounded-lg border px-3 py-1.5 text-sm ${
                        activeCollectionName === col.name
                          ? "border-blue-300 bg-blue-50"
                          : "border-gray-200"
                      }`}
                    >
                      <div className="min-w-0">
                        <span className="font-medium text-gray-900">
                          {col.name}
                        </span>
                        <span className="ml-2 text-xs text-gray-500">
                          ({col.breakpoints.length})
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleLoadCollectionClick(col.name)}
                          className="text-xs font-medium text-blue-600 hover:text-blue-700"
                        >
                          Load
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            deleteCollection(col.name);
                            toast?.showToast(
                              `Deleted collection "${col.name}".`,
                              "info",
                            );
                          }}
                          className="text-xs text-red-600 hover:text-red-700"
                        >
                          Delete
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              {/* Import JSON panel */}
              {importOpen && (
                <div className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-3">
                  <label
                    htmlFor="breakpoint-import-json"
                    className="block text-xs font-medium text-gray-700 mb-1"
                  >
                    Paste exported collections JSON
                  </label>
                  <textarea
                    id="breakpoint-import-json"
                    value={importText}
                    onChange={(e) => setImportText(e.target.value)}
                    rows={4}
                    placeholder='{"version": 1, "collections": [...]}'
                    className="w-full rounded border border-gray-300 bg-white p-2 font-mono text-xs focus:ring-2 focus:ring-blue-500 outline-none"
                  />
                  <div className="mt-2 flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setImportOpen(false);
                        setImportText("");
                      }}
                      className="px-2.5 py-1 text-xs rounded hover:bg-gray-200"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleImportSubmit}
                      className="px-3 py-1 text-xs bg-blue-600 text-white rounded hover:bg-blue-700"
                    >
                      Apply import
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Confirmation dialog before overwriting collection or unsaved changes */}
            {pendingConfirm && (
              <div
                role="alertdialog"
                aria-modal="true"
                aria-label="Confirm overwrite"
                className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
              >
                <p className="font-medium mb-2">
                  {pendingConfirm.kind === "overwrite_collection" &&
                    `Overwrite existing collection "${pendingConfirm.name}" with the current breakpoints?`}
                  {pendingConfirm.kind === "load_collection" &&
                    `You have unsaved breakpoint changes. Discard them and load "${pendingConfirm.name}"?`}
                  {pendingConfirm.kind === "import_overwrite" &&
                    `Import will overwrite existing collections (${pendingConfirm.conflictingNames.join(", ")}). Continue?`}
                </p>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setPendingConfirm(null)}
                    className="px-3 py-1 text-xs rounded border border-amber-300 bg-white hover:bg-amber-100"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmPending}
                    className="px-3 py-1 text-xs rounded bg-amber-600 text-white hover:bg-amber-700"
                  >
                    Confirm overwrite
                  </button>
                </div>
              </div>
            )}

            {/* Footer */}
            <div className="flex justify-between items-center mt-4">
              {breakpoints.length > 0 ? (
                <button
                  type="button"
                  onClick={handleClearAll}
                  className={`px-3 py-2 text-sm rounded-lg transition-colors ${
                    confirmClear
                      ? "bg-red-600 text-white hover:bg-red-700"
                      : "text-red-600 hover:bg-red-50"
                  }`}
                >
                  {confirmClear ? "Confirm clear all" : "Clear all"}
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                onClick={handleClose}
                className="px-4 py-2 text-sm rounded-lg hover:bg-gray-100"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
