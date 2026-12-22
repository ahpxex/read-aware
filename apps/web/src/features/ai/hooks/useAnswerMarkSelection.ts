import { useCallback, useEffect, useState, type RefObject } from "react";
import { answerMarkAt, answerSelection, type AnswerSelection } from "../lib/answer-mark-selection";

/** A rect in the transcript content's own coordinates (it scrolls with them). */
export type ContentRect = { left: number; top: number; width: number; height: number };

/** What the mark menu acts on: words just selected in a reply, or a mark pressed. */
export type AnswerMarkTarget =
  | { kind: "selection"; selection: AnswerSelection; rect: ContentRect }
  | { kind: "mark"; markId: string; messageId: string; rect: ContentRect };

/** Marks the mark menu's own element: presses on it are not presses on the transcript. */
export const ANSWER_MARK_MENU_ATTR = "data-answer-mark-menu";

/**
 * Follows the reader's selection in a transcript (`contentRef`): words of one
 * saved reply's prose offer to be marked, and a press on a mark offers to
 * remove it. The selection is read when the pointer or a key comes up — not
 * on every change while it is being dragged — and the offer goes when the
 * selection collapses, on Escape, or on a press elsewhere.
 */
export function useAnswerMarkSelection(contentRef: RefObject<HTMLElement | null>, enabled: boolean) {
  const [target, setTarget] = useState<AnswerMarkTarget | null>(null);
  const dismiss = useCallback(() => setTarget(null), []);

  useEffect(() => {
    const content = contentRef.current;
    if (!content || !enabled) {
      setTarget(null);
      return;
    }
    const doc = content.ownerDocument;
    const relative = (rect: DOMRect): ContentRect => {
      const box = content.getBoundingClientRect();
      return { left: rect.left - box.left, top: rect.top - box.top, width: rect.width, height: rect.height };
    };
    const onMenu = (node: EventTarget | null) =>
      node instanceof Element && !!node.closest(`[${ANSWER_MARK_MENU_ATTR}]`);
    const read = (event: Event) => {
      if (onMenu(event.target)) return;
      if (event instanceof KeyboardEvent && event.key === "Escape") return setTarget(null);
      const selection = doc.getSelection();
      if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0);
        const found = content.contains(range.commonAncestorContainer) ? answerSelection(range) : null;
        setTarget(
          found ? { kind: "selection", selection: found, rect: relative(range.getBoundingClientRect()) } : null,
        );
        return;
      }
      const mark = event.type === "pointerup" ? answerMarkAt(event.target) : null;
      const element = mark && (event.target as Element).closest("mark");
      setTarget(mark && element ? { kind: "mark", ...mark, rect: relative(element.getBoundingClientRect()) } : null);
    };
    const onSelectionChange = () => {
      const selection = doc.getSelection();
      if (!selection || selection.isCollapsed) setTarget((current) => (current?.kind === "selection" ? null : current));
    };
    const onPressOutside = (event: PointerEvent) => {
      if (!onMenu(event.target) && !(event.target instanceof Node && content.contains(event.target))) setTarget(null);
    };
    content.addEventListener("pointerup", read);
    content.addEventListener("keyup", read);
    doc.addEventListener("selectionchange", onSelectionChange);
    doc.addEventListener("pointerdown", onPressOutside, true);
    return () => {
      content.removeEventListener("pointerup", read);
      content.removeEventListener("keyup", read);
      doc.removeEventListener("selectionchange", onSelectionChange);
      doc.removeEventListener("pointerdown", onPressOutside, true);
    };
  }, [contentRef, enabled]);

  return { target, dismiss };
}
