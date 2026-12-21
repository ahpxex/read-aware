/**
 * Clipboard write + transient "copied" feedback for per-message copy actions.
 * The timer resets on rapid re-copy and is cleaned up on unmount. A copy the
 * clipboard refuses (the webview not focused, permission withheld) is logged
 * and told with a destructive toast: without it the reader would paste
 * whatever the clipboard held before, believing the message was copied.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@read-aware/ui";
import { createLogger } from "@/platform/logger";

const log = createLogger("chat-copy");

export function useCopyToClipboard(
  /** What the toast says when the clipboard refuses, naming what was not copied. */
  failureMessage: string,
  resetMs = 1500,
): {
  copied: boolean;
  copy: (text: string) => Promise<void>;
} {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const copy = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
      } catch (error) {
        log.warn("Could not copy to the clipboard", error);
        window.clearTimeout(timerRef.current);
        setCopied(false);
        toast({ variant: "destructive", description: failureMessage });
        return;
      }
      setCopied(true);
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), resetMs);
    },
    [failureMessage, resetMs, toast],
  );

  return { copied, copy };
}
