/**
 * useKeyboardHeight
 *
 * Returns the current software-keyboard height in pixels (0 when closed).
 *
 * Strategy (in priority order):
 *   1. VirtualKeyboard API (Chrome 94+, Android WebView) — most accurate.
 *   2. visualViewport resize — universally supported on mobile browsers.
 *
 * The viewport height never changes on desktop, so both branches naturally
 * return 0 there, keeping the hook side-effect free for non-mobile users.
 */

"use client";

import { useEffect, useState } from "react";

function getKeyboardHeight(): number {
  // VirtualKeyboard API (Chromium 94+)
  const vk = (navigator as unknown as { virtualKeyboard?: { boundingRect: DOMRect } }).virtualKeyboard;
  if (vk) {
    return vk.boundingRect.height;
  }

  // visualViewport fallback
  if (typeof window !== "undefined" && window.visualViewport) {
    // keyboard height ≈ difference between layout and visual viewport heights
    const keyboardH = window.innerHeight - window.visualViewport.height - window.visualViewport.offsetTop;
    return Math.max(0, keyboardH);
  }

  return 0;
}

export function useKeyboardHeight(): number {
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const update = () => setKeyboardHeight(getKeyboardHeight());

    // VirtualKeyboard API
    const vk = (navigator as unknown as { virtualKeyboard?: EventTarget & { boundingRect: DOMRect; overlaysContent: boolean } }).virtualKeyboard;
    if (vk) {
      // Opt in to the overlay model so the keyboard doesn't resize the viewport
      vk.overlaysContent = true;
      vk.addEventListener("geometrychange", update);
      return () => vk.removeEventListener("geometrychange", update);
    }

    // visualViewport fallback
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", update);
      window.visualViewport.addEventListener("scroll", update);
      return () => {
        window.visualViewport!.removeEventListener("resize", update);
        window.visualViewport!.removeEventListener("scroll", update);
      };
    }
  }, []);

  return keyboardHeight;
}
