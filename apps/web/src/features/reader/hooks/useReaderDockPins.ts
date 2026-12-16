import { useCallback } from "react";
import { useAtomValue } from "jotai";
import { useToast } from "@read-aware/ui";
import { describeError } from "../../../i18n";
import { IpcError } from "../../../platform/ipc";
import { createLogger } from "../../../platform/logger";
import { readerDockPinsAtom, setReaderDockPinned, type ReaderDockSide } from "../lib/reader-dock-pins";

const log = createLogger("reader-dock-pins");

/** The pinned dock sides, and the toggle each dock's pin button calls. */
export function useReaderDockPins() {
  const pins = useAtomValue(readerDockPinsAtom);
  const { toast } = useToast();
  const togglePin = useCallback(
    (side: ReaderDockSide) => {
      void setReaderDockPinned(side, !pins[side]).catch((error) => {
        log.warn("Dock pin save failed", error);
        // Native KV failures already have a global localized write-failure toast.
        if (!(error instanceof IpcError && error.command === "set_kv"))
          toast({ variant: "destructive", description: describeError(error).body });
      });
    },
    [pins, toast],
  );
  return { pins, togglePin };
}
