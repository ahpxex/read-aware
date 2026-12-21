import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * Keeps focus on an item moved from its own menu. The move re-renders the
 * item — further along its list, or remounted in another list — and the
 * browser drops focus from a node that is moved or removed, so once the new
 * arrangement has rendered, focus goes to the item's trigger wherever it now is.
 *
 * `pending` names the item to focus (null when none); `onFocused` is called
 * once it has been, so the request is spent. Every trigger registers through
 * the returned `triggerRef(key)`.
 */
export function useMovedItemFocus(
  pending: string | null,
  onFocused: () => void,
): (key: string) => (element: HTMLButtonElement | null) => void {
  const triggers = useRef(new Map<string, HTMLButtonElement>());
  const refs = useRef(new Map<string, (element: HTMLButtonElement | null) => void>());
  const onFocusedRef = useRef(onFocused);
  onFocusedRef.current = onFocused;

  useLayoutEffect(() => {
    if (pending === null) return;
    triggers.current.get(pending)?.focus();
    onFocusedRef.current();
  }, [pending]);

  return useCallback((key: string) => {
    let ref = refs.current.get(key);
    if (!ref) {
      ref = (element) => {
        // A remount attaches the new node after the old one detached.
        if (element) triggers.current.set(key, element);
        else triggers.current.delete(key);
      };
      refs.current.set(key, ref);
    }
    return ref;
  }, []);
}
