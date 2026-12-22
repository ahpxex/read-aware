import { useCallback, useEffect, useState } from "react";

/** How long a copy action shows that it copied. */
const COPIED_MS = 1200;

/** Copies the words; false when they were not copied (the surface has said so). */
export type CopyAction = () => Promise<boolean | void> | boolean | void;

/**
 * A menu's copy action and its brief "Copied" state. `passageKey` names the
 * words the menu acts on: other words have not been copied.
 */
export function useCopiedFeedback(passageKey: string | null, onCopy: CopyAction) {
  const [copied, setCopied] = useState<{ key: string | null } | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = useCallback(async () => {
    if ((await onCopy()) === false) return;
    setCopied({ key: passageKey });
  }, [onCopy, passageKey]);
  return { copied: copied !== null && copied.key === passageKey, copy };
}
