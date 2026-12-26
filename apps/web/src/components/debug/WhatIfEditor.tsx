"use client";

import { useEffect, useState, useCallback } from "react";
import { useSessionStore } from "@/store/session";
import type { Network } from "@/lib/types";

const NETWORKS: Network[] = ["mainnet", "testnet", "futurenet", "custom"];

export default function WhatIfEditor() {
  const {
    whatIfArgs,
    whatIfNetwork,
    undoStack,
    redoStack,
    canUndo,
    canRedo,
    setWhatIfArgs,
    undo,
    redo,
    resetWhatIf,
  } = useSessionStore();

  // Local draft — synced from store but edited locally before committing
  const [draftArgs, setDraftArgs] = useState<string[]>(
    whatIfArgs.length > 0 ? whatIfArgs : ["", "", ""]
  );
  const [draftNetwork, setDraftNetwork] = useState<Network>(whatIfNetwork);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  // Keep local draft in sync when store changes (e.g. after undo/redo)
  useEffect(() => {
    setDraftArgs(whatIfArgs.length > 0 ? whatIfArgs : ["", "", ""]);
    setDraftNetwork(whatIfNetwork);
  }, [whatIfArgs, whatIfNetwork]);

  // Commit current draft to the store
  const commit = useCallback(
    (args: string[], network: Network) => {
      setWhatIfArgs(args, network);
    },
    [setWhatIfArgs]
  );

  const handleArgChange = (index: number, value: string) => {
    const updated = [...draftArgs];
    updated[index] = value;
    setDraftArgs(updated);
    commit(updated, draftNetwork);
  };

  const handleNetworkChange = (network: Network) => {
    setDraftNetwork(network);
    commit(draftArgs, network);
  };

  const handleAddArg = () => {
    const updated = [...draftArgs, ""];
    setDraftArgs(updated);
    commit(updated, draftNetwork);
  };

  const handleRemoveArg = (index: number) => {
    const updated = draftArgs.filter((_, i) => i !== index);
    setDraftArgs(updated);
    commit(updated, draftNetwork);
  };

  const handleReset = () => {
    resetWhatIf();
    setDraftArgs(["", "", ""]);
    setDraftNetwork("mainnet");
  };

  // Keyboard shortcuts: Cmd/Ctrl+Z → undo, Cmd/Ctrl+Shift+Z → redo
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;

      if (e.key === "z" && !e.shiftKey) {
        e.preventDefault();
        if (canUndo) undo();
      } else if ((e.key === "z" && e.shiftKey) || e.key === "y") {
        e.preventDefault();
        if (canRedo) redo();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [canUndo, canRedo, undo, redo]);

  const totalSteps = undoStack.length + 1;
  const currentStep = undoStack.length + 1;

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900 text-sm text-slate-200">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <h2 className="font-semibold text-violet-400">What-If Editor</h2>
        <span className="text-xs text-slate-500">
          Step {currentStep} of {totalSteps + redoStack.length}
        </span>
      </div>

      {/* Toolbar */}
      <div className="flex items-center gap-2 border-b border-slate-800 px-4 py-2">
        <button
          onClick={undo}
          disabled={!canUndo}
          title="Undo (Cmd/Ctrl+Z)"
          className="flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors
            disabled:cursor-not-allowed disabled:opacity-40
            enabled:hover:bg-slate-700 enabled:text-slate-200 disabled:text-slate-500"
        >
          ↩ Undo
        </button>
        <button
          onClick={redo}
          disabled={!canRedo}
          title="Redo (Cmd/Ctrl+Shift+Z)"
          className="flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors
            disabled:cursor-not-allowed disabled:opacity-40
            enabled:hover:bg-slate-700 enabled:text-slate-200 disabled:text-slate-500"
        >
          ↪ Redo
        </button>
        <div className="flex-1" />
        <button
          onClick={handleReset}
          className="rounded px-2 py-1 text-xs font-medium text-slate-400 transition-colors hover:bg-slate-700 hover:text-slate-200"
        >
          Reset
        </button>
      </div>

      {/* Network selector */}
      <div className="border-b border-slate-800 px-4 py-3">
        <label className="mb-1.5 block text-xs font-medium text-slate-400">
          Network
        </label>
        <div className="flex gap-2">
          {NETWORKS.map((n) => (
            <button
              key={n}
              onClick={() => handleNetworkChange(n)}
              className={`rounded px-3 py-1 text-xs font-medium capitalize transition-colors ${
                draftNetwork === n
                  ? "bg-violet-600 text-white"
                  : "bg-slate-800 text-slate-400 hover:bg-slate-700 hover:text-slate-200"
              }`}
            >
              {n}
            </button>
          ))}
        </div>
      </div>

      {/* Arguments */}
      <div className="px-4 py-3">
        <div className="mb-2 flex items-center justify-between">
          <label className="text-xs font-medium text-slate-400">
            Arguments
          </label>
          <button
            onClick={handleAddArg}
            className="rounded px-2 py-0.5 text-xs font-medium text-violet-400 transition-colors hover:bg-slate-800"
          >
            + Add
          </button>
        </div>
        <div className="space-y-2">
          {draftArgs.map((arg, i) => (
            <div key={i} className="flex items-center gap-2">
              <span className="w-6 shrink-0 text-right text-xs text-slate-600">
                {i + 1}
              </span>
              <input
                type="text"
                value={arg}
                onChange={(e) => handleArgChange(i, e.target.value)}
                placeholder={`arg[${i}]`}
                className="flex-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs
                  text-slate-200 placeholder-slate-600 outline-none transition-colors
                  focus:border-violet-500 focus:ring-1 focus:ring-violet-500/30"
              />
              <button
                onClick={() => handleRemoveArg(i)}
                disabled={draftArgs.length <= 1}
                className="shrink-0 rounded px-1.5 py-1 text-xs text-slate-600 transition-colors
                  hover:bg-slate-800 hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-30"
                title="Remove argument"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Keyboard shortcuts section */}
      <div className="border-t border-slate-800 px-4 py-2">
        <button
          onClick={() => setShortcutsOpen((o) => !o)}
          className="flex w-full items-center justify-between text-xs text-slate-500 transition-colors hover:text-slate-300"
        >
          <span>⌨️ Keyboard Shortcuts</span>
          <span>{shortcutsOpen ? "▲" : "▼"}</span>
        </button>
        {shortcutsOpen && (
          <div className="mt-2 space-y-1 rounded-lg bg-slate-800/60 px-3 py-2">
            <ShortcutRow keys="Cmd/Ctrl + Z" label="Undo last argument edit" />
            <ShortcutRow keys="Cmd/Ctrl + Shift + Z" label="Redo" />
          </div>
        )}
      </div>
    </div>
  );
}

function ShortcutRow({ keys, label }: { keys: string; label: string }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <code className="rounded bg-slate-700 px-1.5 py-0.5 text-[11px] text-violet-300">
        {keys}
      </code>
      <span className="text-xs text-slate-400">{label}</span>
    </div>
  );
}
