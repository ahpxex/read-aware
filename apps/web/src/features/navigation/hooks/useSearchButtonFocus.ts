import { useEffect, useRef, type RefObject } from "react";
import type { TopNav } from "@/state/ui";

/**
 * The search icon of a header whose page search takes its place while open:
 * when that search is put away, the focus its field held returns to the icon.
 * Not when the search only went with its page.
 */
export function useSearchButtonFocus(searching: boolean, page: TopNav): RefObject<HTMLButtonElement | null> {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const last = useRef({ searching, page });
  useEffect(() => {
    const closed = last.current.searching && !searching && last.current.page === page;
    last.current = { searching, page };
    const held = document.activeElement;
    if (closed && (!held || held === document.body)) buttonRef.current?.focus();
  }, [searching, page]);
  return buttonRef;
}
