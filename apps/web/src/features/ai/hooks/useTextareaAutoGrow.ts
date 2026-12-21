import { useLayoutEffect, type RefObject } from "react";

/**
 * Grow a textarea with its content up to `maxHeight`, then let it scroll. The
 * chat composer and the in-place editor of a sent message share it, so both
 * fields size the same way.
 */
export function useTextareaAutoGrow(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  maxHeight: number,
): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // An empty draft is one row at its CSS size. Measuring it would force a
    // synchronous layout of the whole surface while it is still mounting.
    if (!value) {
      el.style.height = "";
      return;
    }
    el.style.height = "auto";
    // scrollHeight is 0 while the field's surface is display:none (a chat tab
    // not yet shown). Don't lock the height to 0 — leave it to the CSS
    // min-height until the field is visible, then it sizes on the next edit.
    if (el.scrollHeight === 0) return;
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  }, [ref, value, maxHeight]);
}
