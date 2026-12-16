import { useCallback } from "react";
import { useAtomValue } from "jotai";
import { useToast } from "@read-aware/ui";
import { describeError } from "../../../i18n";
import { IpcError } from "../../../platform/ipc";
import { createLogger } from "../../../platform/logger";
import { causalActor } from "../../../platform/domain-actor";
import { readingRuntime } from "../../../domain/reading-runtime";
import { readerDockPinsAtom, setReaderDockPinned, type ReaderDockSide } from "../lib/reader-dock-pins";

const log = createLogger("reader-dock-pins");

/**
 * The pinned dock sides, and the toggle each dock's pin button calls. An
 * unpinned dock floats and shows only with the chrome, so unpinning one while
 * the chrome is hidden first brings the chrome back: the dock the reader is
 * using stays in front of them instead of vanishing under the pointer.
 */
export function useReaderDockPins(bookId: string, controlsVisible: boolean) {
  const pins = useAtomValue(readerDockPinsAtom);
  const { toast } = useToast();
  const togglePin = useCallback(
    (side: ReaderDockSide) => {
      const pinned = !pins[side];
      const origin = causalActor("user");
      const reveal =
        pinned || controlsVisible
          ? Promise.resolve()
          : readingRuntime.setControls(true, undefined, { bookId }, origin).then(
              () => undefined,
              // The pin still changes; the dock then waits for the chrome.
              (error: unknown) => log.warn("Revealing the controls before unpinning a dock failed", error),
            );
      void reveal
        .then(() => setReaderDockPinned(side, pinned, origin))
        .catch((error: unknown) => {
          log.warn("Dock pin save failed", error);
          // Native KV failures already have a global localized write-failure toast.
          if (!(error instanceof IpcError && error.command === "set_kv"))
            toast({ variant: "destructive", description: describeError(error).body });
        });
    },
    [bookId, controlsVisible, pins, toast],
  );
  return { pins, togglePin };
}
