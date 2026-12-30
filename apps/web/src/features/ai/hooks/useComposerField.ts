import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Sizes a composer's field, and decides where it stands. Words that fit one
 * line share the row with the buttons; words that need a second one take the
 * composer's whole width, and the buttons go under them (`data-stacked` on
 * the row). `stacked` keeps the buttons there whatever the words are, where
 * there are too many of them to leave the field room.
 *
 * Whether the words fit is always measured beside the buttons, so typing past
 * the line's end and back again gives the same answer both times.
 */
export function useComposerField(
  fieldRef: RefObject<HTMLTextAreaElement | null>,
  { value, maxHeight, stacked }: { value: string; maxHeight: number; stacked: boolean },
): RefObject<HTMLDivElement | null> {
  const rowRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const row = rowRef.current;
    const field = fieldRef.current;
    if (!row || !field) return;
    const fit = () => {
      row.toggleAttribute("data-stacked", stacked);
      field.style.height = "";
      // An empty draft is one row at its CSS size. Measuring it would force a
      // synchronous layout of the whole surface while it is still mounting.
      if (!value) return;
      field.style.height = "auto";
      if (!stacked && field.scrollHeight > field.clientHeight) row.setAttribute("data-stacked", "");
      // 0 while the field's surface is display:none (a chat tab not yet shown):
      // its CSS size stands until it has a width, which measures it again.
      field.style.height = field.scrollHeight === 0 ? "" : `${Math.min(field.scrollHeight, maxHeight)}px`;
    };
    fit();
    let width = row.clientWidth;
    const observer = new ResizeObserver(() => {
      if (row.clientWidth === width) return;
      width = row.clientWidth;
      fit();
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, [fieldRef, value, maxHeight, stacked]);

  return rowRef;
}
