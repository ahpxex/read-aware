import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useAtomValue } from "jotai";
import { snapSelectionRange, type SelectionOverlayRect } from "@/features/selection";
import { selectionSettingsAtom } from "@/state/ui";
import { answerMarkAt, answerMarkRange, selectedWords, type SelectedWords } from "../lib/reply-selection";

/** What a menu over the transcript acts on: words just selected, or a mark pressed. */
export type ReplyTarget = { kind: "words"; words: SelectedWords } | { kind: "mark"; markId: string; messageId: string };

/** How long a selection made without a pointer (the keyboard, touch handles) rests before its menu shows. */
const RESTING_MS = 250;

const sameRange = (a: Range, b: Range) =>
  a.startContainer === b.startContainer &&
  a.startOffset === b.startOffset &&
  a.endContainer === b.endContainer &&
  a.endOffset === b.endOffset;

/**
 * Follows what the reader selects in a transcript and where its menu goes.
 *
 * A press is followed on the whole document, so a drag let go over the
 * composer, the margin or the book still ends here, and the selection is read
 * once the browser has settled it, not in the middle of the release. Words
 * are read as `selectedWords` cuts them, and with smart selection on, a drag
 * inside one block moves onto the word, clause and sentence edges it nearly
 * reaches, as in the book; a selection made with the keyboard, or adjusted
 * with Shift or by its handles, stays exactly as made.
 *
 * The menu goes when the selection does, on Escape, and on a press anywhere
 * but itself; while its words are scrolled out of view it waits.
 */
export function useReplySelection({
  viewport,
  contentRef,
  menuRef,
  revision,
}: {
  /** The scrolling region: presses in it are presses on the transcript, and words outside it are out of view. */
  viewport: HTMLElement | null;
  contentRef: RefObject<HTMLElement | null>;
  /** Holds the menus, which are placed in its box: presses there act on the target. */
  menuRef: RefObject<HTMLElement | null>;
  /** Changes when the replies are drawn anew (their marks changed). */
  revision: unknown;
}) {
  const snapToText = useAtomValue(selectionSettingsAtom).snapToText;
  const snapRef = useRef(snapToText);
  snapRef.current = snapToText;
  const [target, setTarget] = useState<ReplyTarget | null>(null);
  const [anchorRect, setAnchorRect] = useState<SelectionOverlayRect | null>(null);
  const targetRef = useRef(target);
  targetRef.current = target;
  // A selection the app made to point at words, not one to act on.
  const pointingRef = useRef(false);

  useEffect(() => {
    if (!viewport) {
      setTarget(null);
      return;
    }
    const doc = viewport.ownerDocument;
    let press: { inside: boolean; on: Element | null } | null = null;
    let input: "mouse" | "touch" | "key" = "mouse";
    // The live selection's edges are settled: they were snapped, or the reader is adjusting them.
    let settled = false;
    let timer = 0;
    // A press ended and its selection is about to be read.
    let releasing = false;

    const onMenu = (node: EventTarget | null) => node instanceof Node && !!menuRef.current?.contains(node);
    const later = (run: () => void, ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(run, ms);
    };

    const read = (pressed: Element | null, snap: boolean) => {
      const content = contentRef.current;
      const selection = doc.getSelection();
      if (!content || !selection) return;
      if (selection.isCollapsed || selection.rangeCount === 0) {
        const mark = answerMarkAt(pressed);
        setTarget(mark ? { kind: "mark", ...mark } : null);
        return;
      }
      if (pointingRef.current) return;
      if (!content.contains(selection.anchorNode)) return setTarget(null);
      const live = selection.getRangeAt(0);
      let words = selectedWords(content, live);
      if (!words) return setTarget(null);
      if (snap && !settled && snapRef.current && words.block) {
        const code = words.range.commonAncestorContainer;
        const inCode = (code instanceof Element ? code : code.parentElement)?.closest("pre");
        const snapped = snapSelectionRange(words.range, {
          root: words.block,
          mode: inCode ? "words" : "text",
        });
        settled = true;
        if (snapped) words = selectedWords(content, snapped) ?? words;
      }
      // What shows as selected is what the menu acts on.
      if (!sameRange(words.range, live)) {
        selection.removeAllRanges();
        selection.addRange(words.range);
      }
      const next = words;
      setTarget((current) =>
        current?.kind === "words" && sameRange(current.words.range, next.range)
          ? current
          : { kind: "words", words: next },
      );
    };

    const release = () => {
      const ended = press;
      press = null;
      if (!ended?.inside) return;
      // The browser still has the click to handle, which may drop the selection.
      releasing = true;
      later(() => {
        releasing = false;
        read(ended.on, true);
      }, 0);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (onMenu(event.target)) return;
      window.clearTimeout(timer);
      releasing = false;
      const on = event.target instanceof Element ? event.target : null;
      press = { inside: !!on && viewport.contains(on), on };
      input = event.pointerType === "touch" ? "touch" : "mouse";
      settled = event.shiftKey;
      pointingRef.current = false;
      setTarget(null);
    };
    const onPointerMove = (event: PointerEvent) => {
      // The release happened where no event of it reached this document.
      if (press && event.pointerType === "mouse" && event.buttons === 0) release();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      input = "key";
      if (event.key !== "Escape" || !targetRef.current) return;
      // Escape closes what is on top: the menu, not the panel under it.
      event.preventDefault();
      event.stopPropagation();
      setTarget(null);
    };
    const onSelectionChange = () => {
      const selection = doc.getSelection();
      if (!selection || selection.isCollapsed) {
        settled = false;
        pointingRef.current = false;
        setTarget((current) => (current?.kind === "words" ? null : current));
        return;
      }
      // The browser reports a drag's selection late, after its release too: that read is on its way.
      if (press || releasing) return;
      // Reading what this hook wrote back finds the same words and changes nothing.
      later(() => read(null, input === "touch"), RESTING_MS);
    };

    doc.addEventListener("pointerdown", onPointerDown, true);
    doc.addEventListener("pointermove", onPointerMove, true);
    doc.addEventListener("pointerup", release, true);
    doc.addEventListener("pointercancel", release, true);
    doc.addEventListener("keydown", onKeyDown, true);
    doc.addEventListener("selectionchange", onSelectionChange);
    return () => {
      window.clearTimeout(timer);
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("pointermove", onPointerMove, true);
      doc.removeEventListener("pointerup", release, true);
      doc.removeEventListener("pointercancel", release, true);
      doc.removeEventListener("keydown", onKeyDown, true);
      doc.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [viewport, contentRef, menuRef]);

  /** The target's words as they are drawn now. */
  const targetRange = useCallback(
    (of: ReplyTarget): Range | null => {
      const content = contentRef.current;
      if (!content) return null;
      if (of.kind === "mark") return answerMarkRange(content, of.markId);
      // Words drawn anew are not these nodes any more.
      return content.contains(of.words.range.commonAncestorContainer) ? of.words.range : null;
    },
    [contentRef],
  );

  useLayoutEffect(() => {
    if (!target || !viewport) {
      setAnchorRect(null);
      return;
    }
    const place = () => {
      const box = viewport.getBoundingClientRect();
      const frame = (menuRef.current ?? viewport).getBoundingClientRect();
      const rect = targetRange(target)?.getBoundingClientRect();
      const top = rect ? Math.max(rect.top, box.top) : 0;
      const bottom = rect ? Math.min(rect.bottom, box.bottom) : 0;
      const next =
        rect && bottom > top
          ? { left: rect.left - frame.left, top: top - frame.top, width: rect.width, height: bottom - top }
          : null;
      setAnchorRect((current) =>
        current && next && (["left", "top", "width", "height"] as const).every((side) => current[side] === next[side])
          ? current
          : next,
      );
    };
    place();
    viewport.addEventListener("scroll", place, { capture: true, passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(viewport);
    if (contentRef.current) observer?.observe(contentRef.current);
    return () => {
      viewport.removeEventListener("scroll", place, true);
      observer?.disconnect();
    };
  }, [target, viewport, contentRef, menuRef, targetRange, revision]);

  /** The action is done: the menu goes, and the selection it acted on with it. */
  const finish = useCallback(() => {
    if (targetRef.current?.kind === "words") viewport?.ownerDocument.getSelection()?.removeAllRanges();
    setTarget(null);
  }, [viewport]);

  /** Bring words into view and show them selected, without offering to act on them. */
  const pointAt = useCallback(
    (range: Range) => {
      if (!viewport) return;
      const box = viewport.getBoundingClientRect();
      const rect = range.getBoundingClientRect();
      viewport.scrollBy({ top: rect.top - box.top - Math.max(16, (box.height - rect.height) / 3) });
      const selection = viewport.ownerDocument.getSelection();
      if (!selection) return;
      setTarget(null);
      selection.removeAllRanges();
      selection.addRange(range);
      pointingRef.current = true;
    },
    [viewport],
  );

  return { target, anchorRect, targetRange, finish, pointAt };
}
