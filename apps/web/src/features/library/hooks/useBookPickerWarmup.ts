import { useEffect, useRef } from "react";
import { isMacOS, isTauri } from "@/platform/environment";
import { warmupBookPickerNative } from "../lib/pick-book-files";

/** The reader's hands have been off the app this long. */
const QUIET_MS = 2500;
const INPUT = ["pointerdown", "pointermove", "wheel", "keydown"] as const;

/**
 * Make macOS's file panel ready before Import is first clicked. AppKit
 * connects it on the main thread, which stops the whole window for 300 ms or
 * more, so it waits for a moment nobody would see that: the shelf is showing
 * (`enabled`) and neither pointer nor keyboard has moved for a while. Someone
 * who reaches for Import before that waits for the panel once.
 */
export function useBookPickerWarmup(enabled: boolean): void {
  const warmed = useRef(false);
  useEffect(() => {
    if (!enabled || warmed.current || !isTauri() || !isMacOS()) return;
    let timer = 0;
    const wait = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        warmed.current = true;
        stop();
        void warmupBookPickerNative();
      }, QUIET_MS);
    };
    const stop = () => {
      window.clearTimeout(timer);
      for (const type of INPUT) window.removeEventListener(type, wait, true);
    };
    for (const type of INPUT) window.addEventListener(type, wait, { capture: true, passive: true });
    wait();
    return stop;
  }, [enabled]);
}
