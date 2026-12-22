import { useCallback, useEffect, useState } from "react";

/** How long a copy action shows that it copied. */
const COPIED_MS = 1200;

/**
 * A menu's copy action and its brief "Copied" state. `passageKey` names the
 * words the menu acts on: other words have not been copied.
 */
export function useCopiedFeedback(passageKey: string | null, onCopy: () => Promise<void> | void) {
  const [copied, setCopied] = useState<{ key: string | null } | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = useCallback(async () => {
    await onCopy();
    setCopied({ key: passageKey });
  }, [onCopy, passageKey]);
  return { copied: copied !== null && copied.key === passageKey, copy };
}
