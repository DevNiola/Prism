"use client";

import { useSessionStore } from "@/store/session";

export default function StepControls() {
  const { undoStack, redoStack, canUndo, canRedo, undo, redo } =
    useSessionStore();

  // The undo stack length is the number of steps we can step back through.
  const stepBack = undo;
  const stepForward = redo;

  const totalSteps = undoStack.length + 1 + redoStack.length;
  const currentStep = undoStack.length + 1;

  return (
    <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900 px-4 py-2">
      {/* Step label */}
      <span className="mr-2 text-xs text-slate-500">
        Step{" "}
        <span className="font-semibold text-slate-300">{currentStep}</span>
        {" / "}
        <span className="font-semibold text-slate-300">{totalSteps}</span>
      </span>

      {/* Step Back */}
      <ControlButton
        onClick={stepBack}
        disabled={!canUndo}
        title="Step Back (Cmd/Ctrl+Z)"
        label="⟵ Step Back"
      />

      {/* Step Forward */}
      <ControlButton
        onClick={stepForward}
        disabled={!canRedo}
        title="Step Forward (Cmd/Ctrl+Shift+Z)"
        label="Step Forward ⟶"
      />

      <div className="mx-1 h-4 w-px bg-slate-700" />

      {/* Undo */}
      <ControlButton
        onClick={undo}
        disabled={!canUndo}
        title="Undo (Cmd/Ctrl+Z)"
        label="↩ Undo"
        accent
      />

      {/* Redo */}
      <ControlButton
        onClick={redo}
        disabled={!canRedo}
        title="Redo (Cmd/Ctrl+Shift+Z)"
        label="↪ Redo"
        accent
      />
    </div>
  );
}

interface ControlButtonProps {
  onClick: () => void;
  disabled: boolean;
  title: string;
  label: string;
  accent?: boolean;
}

function ControlButton({
  onClick,
  disabled,
  title,
  label,
  accent,
}: ControlButtonProps) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`rounded px-2.5 py-1 text-xs font-medium transition-colors
        disabled:cursor-not-allowed disabled:opacity-40
        ${
          accent
            ? "enabled:bg-violet-600/20 enabled:text-violet-400 enabled:hover:bg-violet-600/40 disabled:text-slate-500"
            : "enabled:bg-slate-800 enabled:text-slate-300 enabled:hover:bg-slate-700 disabled:text-slate-600"
        }`}
    >
      {label}
    </button>
  );
}
