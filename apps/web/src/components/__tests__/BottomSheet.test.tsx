/**
 * BottomSheet — component regression tests
 *
 * Run with:
 *   pnpm --filter grat-web test
 * or from apps/web/:
 *   pnpm test
 *
 * What is covered
 * ────────────────
 * 1. Sheet is not in the DOM when `open={false}`.
 * 2. Sheet is visible when `open={true}`.
 * 3. Clicking the backdrop calls `onClose`.
 * 4. Clicking inside the panel does NOT call `onClose`.
 * 5. Escape key calls `onClose`.
 * 6. Title and children render correctly.
 * 7. Action row renders when `actions` prop is supplied.
 * 8. Keyboard-open scenario (visualViewport shrinks):
 *    - `data-keyboard-height` attribute on the panel reflects the keyboard height.
 *    - The panel's `bottom` style moves up by the keyboard height so the
 *      actions row stays above the keyboard.
 * 9. Keyboard-close restores `data-keyboard-height` to 0 and `bottom` to
 *    the safe-area inset fallback.
 * 10. Close button (×) calls `onClose`.
 */

import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { BottomSheet } from "../BottomSheet";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function renderSheet(
  props: Partial<React.ComponentProps<typeof BottomSheet>> = {}
) {
  const onClose = props.onClose ?? vi.fn();
  const result = render(
    <BottomSheet
      open={props.open ?? true}
      onClose={onClose}
      title={props.title ?? "Test sheet"}
      actions={props.actions ?? <button>Confirm</button>}
      {...props}
      onClose={onClose}
    >
      {props.children ?? (
        <input data-testid="amount-input" placeholder="Enter amount" />
      )}
    </BottomSheet>
  );
  return { ...result, onClose };
}

/**
 * Simulate a software keyboard opening by shrinking `visualViewport.height`
 * and dispatching a "resize" event.  Returns a cleanup function that restores
 * the original values.
 */
function openKeyboard(keyboardHeight: number) {
  const originalHeight = window.innerHeight;
  const shrunkenHeight = originalHeight - keyboardHeight;

  // jsdom doesn't implement visualViewport natively; create a minimal mock.
  const listeners: Record<string, EventListenerOrEventListenerObject[]> = {};

  const mockViewport = {
    height: shrunkenHeight,
    offsetTop: 0,
    addEventListener: (type: string, cb: EventListenerOrEventListenerObject) => {
      listeners[type] = listeners[type] ?? [];
      listeners[type].push(cb);
    },
    removeEventListener: (type: string, cb: EventListenerOrEventListenerObject) => {
      if (listeners[type]) {
        listeners[type] = listeners[type].filter((l) => l !== cb);
      }
    },
    dispatchEvent: (event: Event) => {
      (listeners[event.type] ?? []).forEach((l) => {
        if (typeof l === "function") l(event);
        else l.handleEvent(event);
      });
      return true;
    },
  };

  Object.defineProperty(window, "visualViewport", {
    value: mockViewport,
    configurable: true,
    writable: true,
  });

  // Trigger the hook
  act(() => {
    mockViewport.dispatchEvent(new Event("resize"));
  });

  return {
    mockViewport,
    restore() {
      // Restore height and remove viewport mock
      Object.defineProperty(window, "visualViewport", {
        value: undefined,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(window, "innerHeight", {
        value: originalHeight,
        configurable: true,
        writable: true,
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("BottomSheet — visibility", () => {
  it("is absent from the DOM when open=false", () => {
    renderSheet({ open: false });
    expect(screen.queryByTestId("bottom-sheet-panel")).toBeNull();
  });

  it("is present in the DOM when open=true", () => {
    renderSheet({ open: true });
    expect(screen.getByTestId("bottom-sheet-panel")).toBeTruthy();
  });
});

describe("BottomSheet — content", () => {
  it("renders the title", () => {
    renderSheet({ title: "Send Amount" });
    expect(screen.getByText("Send Amount")).toBeTruthy();
  });

  it("renders children inside the scrollable body", () => {
    renderSheet();
    expect(screen.getByTestId("amount-input")).toBeTruthy();
  });

  it("renders the action row when actions prop is provided", () => {
    renderSheet({ actions: <button data-testid="confirm-btn">Confirm</button> });
    expect(screen.getByTestId("confirm-btn")).toBeTruthy();
  });

  it("omits the action row when actions prop is undefined", () => {
    renderSheet({ actions: undefined });
    expect(screen.queryByTestId("bottom-sheet-actions")).toBeNull();
  });
});

describe("BottomSheet — dismiss interactions", () => {
  it("calls onClose when the backdrop is clicked", () => {
    const { onClose } = renderSheet();
    fireEvent.click(screen.getByTestId("bottom-sheet-backdrop"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does NOT call onClose when the panel itself is clicked", () => {
    const { onClose } = renderSheet();
    fireEvent.click(screen.getByTestId("bottom-sheet-panel"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("calls onClose when Escape is pressed", () => {
    const { onClose } = renderSheet();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose when the close button is clicked", () => {
    const { onClose } = renderSheet({ title: "My Sheet" });
    const closeBtn = screen.getByRole("button", { name: /close sheet/i });
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not register keyboard handler when open=false", () => {
    const { onClose } = renderSheet({ open: false });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("BottomSheet — keyboard-open scenario (visualViewport shrinks)", () => {
  let restore: () => void;

  beforeEach(() => {
    // Set a known innerHeight so calculations are deterministic
    Object.defineProperty(window, "innerHeight", {
      value: 844,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    restore?.();
  });

  it("reflects keyboard height in data-keyboard-height attribute", () => {
    renderSheet();
    const keyboard = openKeyboard(300);
    restore = keyboard.restore;

    const panel = screen.getByTestId("bottom-sheet-panel");
    // The attribute may be a string; parse it.
    const kbAttr = Number(panel.getAttribute("data-keyboard-height"));
    expect(kbAttr).toBe(300);
  });

  it("sets panel bottom style to keyboard height when keyboard is open", () => {
    renderSheet();
    const keyboard = openKeyboard(300);
    restore = keyboard.restore;

    const panel = screen.getByTestId("bottom-sheet-panel") as HTMLElement;
    // bottom should be set to `300px` so the panel floats above the keyboard
    expect(panel.style.bottom).toBe("300px");
  });

  it("restores keyboard height to 0 when keyboard closes", () => {
    renderSheet();
    const keyboard = openKeyboard(300);

    // Now close the keyboard by restoring height and firing resize
    keyboard.mockViewport.height = 844;
    act(() => {
      keyboard.mockViewport.dispatchEvent(new Event("resize"));
    });
    restore = keyboard.restore;

    const panel = screen.getByTestId("bottom-sheet-panel");
    expect(Number(panel.getAttribute("data-keyboard-height"))).toBe(0);
  });

  it("restores bottom style to safe-area fallback when keyboard closes", () => {
    renderSheet();
    const keyboard = openKeyboard(300);

    keyboard.mockViewport.height = 844;
    act(() => {
      keyboard.mockViewport.dispatchEvent(new Event("resize"));
    });
    restore = keyboard.restore;

    const panel = screen.getByTestId("bottom-sheet-panel") as HTMLElement;
    expect(panel.style.bottom).toBe("env(safe-area-inset-bottom, 0px)");
  });

  it("action row remains present in the DOM when keyboard is open", () => {
    renderSheet({ actions: <button data-testid="pay-btn">Pay</button> });
    const keyboard = openKeyboard(260);
    restore = keyboard.restore;

    // The actions container must still be in the DOM
    expect(screen.getByTestId("bottom-sheet-actions")).toBeTruthy();
    expect(screen.getByTestId("pay-btn")).toBeTruthy();
  });
});
