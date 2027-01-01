import { useCallback, useEffect, useRef, useState } from "react";
import { readingRuntime } from "@/domain/reading-runtime";
import type { SelectionOverlayRect } from "@/features/selection";

type Footnote = { anchorRect: SelectionOverlayRect | null; label: string; text: string };

/**
 * The footnote shown over the page. The engine reads a note some time after
 * the click, so each click takes a number and a note that arrives under an
 * older one is dropped; so is everything of a reading session that ended.
 */
export function useReferencePreview(bookId: string | undefined) {
  const [footnote, setValue] = useState<Footnote | null>(null);
  const revision = useRef(0);
  useEffect(() => {
    let sessionId: string | null = null;
    return readingRuntime.observe((state) => {
      const id = state.status === "ready" && state.bookId === bookId ? state.sessionId : null;
      if (id === sessionId) return;
      sessionId = id;
      revision.current++;
      setValue(null);
    });
  }, [bookId]);
  const beginFootnote = useCallback(() => ++revision.current, []);
  const setFootnote = useCallback((value: Footnote | null, expectedRevision?: number) => {
    if (expectedRevision !== undefined && expectedRevision !== revision.current) return;
    revision.current++;
    setValue(value);
  }, []);
  const closeFootnote = useCallback(() => setFootnote(null), [setFootnote]);
  return { footnote, setFootnote, closeFootnote, beginFootnote };
}
