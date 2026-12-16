import { useCallback } from "react";
import { useAtomValue } from "jotai";
import { useToast } from "@read-aware/ui";
import { describeError } from "../../../i18n";
import { IpcError } from "../../../platform/ipc";
import { createLogger } from "../../../platform/logger";
import { causalActor } from "../../../platform/domain-actor";
import { readingRuntime } from "../../../domain/reading-runtime";
import { readerPinsAtom, setReaderPinned, type ReaderPinTarget } from "../lib/reader-pins";
import { useReaderResponsiveLayout } from "./useReaderResponsiveLayout";

const log = createLogger("reader-pins");

/**
 * Whether the top bar is pinned on screen. Only off a phone: there the bars
 * already take a share of a short screen, so they keep coming and going.
 */
export function useReaderHeaderPinned(): boolean {
  const { exclusive } = useReaderResponsiveLayout();
  return useAtomValue(readerPinsAtom).header && !exclusive;
}

/**
 * The reader's pins, and the toggle each pin button calls. Unpinned, the top
 * bar and a dock show only with the chrome, so unpinning one while the chrome
 * is hidden first brings the chrome back: what the reader is using stays in
 * front of them instead of vanishing under the pointer.
 */
export function useReaderPins(bookId: string, controlsVisible: boolean) {
  const pins = useAtomValue(readerPinsAtom);
  const headerPinned = useReaderHeaderPinned();
  const { toast } = useToast();
  const togglePin = useCallback(
    (target: ReaderPinTarget) => {
      const pinned = !pins[target];
      const origin = causalActor("user");
      const reveal =
        pinned || controlsVisible
          ? Promise.resolve()
          : readingRuntime.setControls(true, undefined, { bookId }, origin).then(
              () => undefined,
              // The pin still changes; what it held then waits for the chrome.
              (error: unknown) => log.warn("Revealing the controls before unpinning failed", error),
            );
      void reveal
        .then(() => setReaderPinned(target, pinned, origin))
        .catch((error: unknown) => {
          log.warn("Pin save failed", error);
          // Native KV failures already have a global localized write-failure toast.
          if (!(error instanceof IpcError && error.command === "set_kv"))
            toast({ variant: "destructive", description: describeError(error).body });
        });
    },
    [bookId, controlsVisible, pins, toast],
  );
  return { pins, headerPinned, togglePin };
}
