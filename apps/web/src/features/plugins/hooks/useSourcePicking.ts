import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from "react";
import { textExtent } from "@read-aware/core";
import { usePhoneViewport } from "@read-aware/ui/media";
import { preferredScrollBehavior } from "@/features/settings/runtime";
import type { PluginResultAnchor, PluginResultRunner } from "../components/plugin-view-types";
import type { PluginBlock } from "../lib/plugin-types";
import { spanKey, spanText, type SourceSpan } from "../lib/source-words";
import { usePluginBeside } from "./usePluginBeside";

type ParallelText = Extract<PluginBlock, { kind: "parallelText" }>;

/** Where a selection's button goes, in the block; `flip` hangs it to the left of its place. */
type Offer = { left: number; top: number; flip: boolean };

/** How long a selection rests before it is offered: a drag, or a finger on its handles, is still changing it. */
const RESTING_MS = 200;

/** The sheet (`half`, see Sheet) and a line of text above it. */
const SHEET_ROOM = "calc(46dvh + 2.5rem)";

const wordAt = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>("[data-pickable]") : null;

const placeOf = (word: HTMLElement) => ({
  part: Number(word.dataset.part),
  start: Number(word.dataset.start),
  end: Number(word.dataset.end),
});

const boxOf = ({ left, top, width, height }: DOMRect): PluginResultAnchor["rect"] => ({ left, top, width, height });

/** The words a selection covers, whole, with the box around them; null for one that is not in the source alone. */
function selectedSpan(root: HTMLElement): { span: SourceSpan; box: DOMRect; last: DOMRect } | null {
  const selection = root.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const inSource = (node: Node | null) =>
    !!node && root.contains(node) && !!(node instanceof Element ? node : node.parentElement)?.closest("[data-source]");
  if (!inSource(selection.anchorNode) || !inSource(selection.focusNode)) return null;
  const range = selection.getRangeAt(0);
  const covered = [...root.querySelectorAll<HTMLElement>("[data-pickable]")].filter((word) => {
    const own = root.ownerDocument.createRange();
    own.selectNodeContents(word);
    return (
      range.compareBoundaryPoints(range.START_TO_END, own) > 0 &&
      range.compareBoundaryPoints(range.END_TO_START, own) < 0
    );
  });
  if (covered.length === 0) return null;
  const first = placeOf(covered[0]!);
  const end = placeOf(covered[covered.length - 1]!);
  const boxes = covered[covered.length - 1]!.getClientRects();
  return {
    span: { from: { part: first.part, start: first.start }, to: { part: end.part, end: end.end } },
    box: range.getBoundingClientRect(),
    last: boxes[boxes.length - 1] ?? range.getBoundingClientRect(),
  };
}

/**
 * Taking words out of a parallel text's source: a press takes one, a selection
 * several, once its button is pressed, so words can still be selected to be
 * copied. With the keyboard the source is one tab stop, the arrows go from
 * word to word and Enter takes the word. `picked` is what the open card is about,
 * or what a selection offers.
 */
export function useSourcePicking(
  { parts, pick }: ParallelText,
  rootRef: RefObject<HTMLDivElement | null>,
  onResult: PluginResultRunner,
) {
  const openKey = usePluginBeside();
  const [asked, setAsked] = useState<SourceSpan | null>(null);
  const [current, setCurrent] = useState({ part: 0, start: 0 });
  const [offer, setOffer] = useState<{ span: SourceSpan; anchor: PluginResultAnchor["rect"]; at: Offer } | null>(null);
  const pickable = pick !== undefined;

  const take = (span: SourceSpan, rect: PluginResultAnchor["rect"]) => {
    if (!pick) return;
    const words = spanText(parts, span);
    setAsked(span);
    setOffer(null);
    void onResult(() => pick.onPick({ ...words, extent: textExtent(words.text) }), {
      presentation: "dialog",
      dialogTitle: words.text,
      beside: { key: spanKey(span), rect },
    });
  };
  const takeWord = (word: HTMLElement, near?: { x: number; y: number }) => {
    const { part, start, end } = placeOf(word);
    setCurrent({ part, start });
    // A word broken over two lines has a box on each; the card belongs to the one pressed.
    const boxes = [...word.getClientRects()];
    const box = boxes.find((rect) => near && near.y >= rect.top && near.y <= rect.bottom) ?? boxes[0];
    take({ from: { part, start }, to: { part, end } }, boxOf(box ?? word.getBoundingClientRect()));
  };

  const pressing = useRef(false);
  const openRef = useRef(openKey);
  useEffect(() => {
    openRef.current = openKey;
  });
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !pickable) return;
    const doc = root.ownerDocument;
    let timer = 0;
    const read = () => {
      // The second press of a double click selects the word whose card the first one opened.
      const selected = openRef.current === null ? selectedSpan(root) : null;
      if (!selected) return setOffer(null);
      const { span, box, last } = selected;
      const frame = root.getBoundingClientRect();
      const right = last.right - frame.left;
      setOffer({
        span,
        // Clear of the whole phrase, at the word it ends on.
        anchor: { left: last.left, top: box.top, width: last.width, height: box.height },
        at: {
          left: Math.max(0, Math.min(right, frame.width)),
          top: last.bottom - frame.top,
          flip: right > frame.width / 2,
        },
      });
    };
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!pressing.current) read();
      }, RESTING_MS);
    };
    const onDown = (event: globalThis.MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-offer]")) return;
      pressing.current = true;
      // What is dragged over is the side the drag began in, not both.
      const side = event.target instanceof Element && root.contains(event.target) ? event.target : null;
      root.dataset.selecting = side?.closest("[data-source]")
        ? "source"
        : side?.closest("[data-target]")
          ? "target"
          : "";
      setOffer(null);
    };
    const onUp = () => {
      pressing.current = false;
      later();
    };
    doc.addEventListener("selectionchange", later);
    doc.addEventListener("mousedown", onDown);
    doc.addEventListener("mouseup", onUp);
    return () => {
      window.clearTimeout(timer);
      doc.removeEventListener("selectionchange", later);
      doc.removeEventListener("mousedown", onDown);
      doc.removeEventListener("mouseup", onUp);
    };
  }, [rootRef, pickable]);

  // On a phone what is said of the words comes up as a sheet over the lower half
  // of the screen; the words move clear of it.
  const phone = usePhoneViewport();
  const askedOpen = asked !== null && spanKey(asked) === openKey;
  const covered = phone && askedOpen;
  useLayoutEffect(() => {
    if (!covered || !asked) return;
    const word = [...(rootRef.current?.querySelectorAll<HTMLElement>("[data-pickable]") ?? [])].find((candidate) => {
      const place = placeOf(candidate);
      return place.part === asked.to.part && place.end === asked.to.end;
    });
    if (!word) return;
    word.style.scrollMarginBottom = SHEET_ROOM;
    word.style.scrollMarginTop = "0.5rem";
    word.scrollIntoView({ block: "nearest", behavior: preferredScrollBehavior() });
  }, [covered, asked, rootRef]);

  const onClick = (event: MouseEvent) => {
    const word = wordAt(event.target);
    // The end of a drag is a click too, on the words it selected.
    if (word && (rootRef.current?.ownerDocument.getSelection()?.isCollapsed ?? true))
      takeWord(word, { x: event.clientX, y: event.clientY });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const word = wordAt(event.target);
    if (!word || !rootRef.current) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      takeWord(word);
      return;
    }
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
    const words = [...rootRef.current.querySelectorAll<HTMLElement>("[data-pickable]")];
    const next = words[words.indexOf(word) + step];
    if (!next) return;
    event.preventDefault();
    const { part, start } = placeOf(next);
    setCurrent({ part, start });
    next.focus();
  };

  return {
    current,
    // A selection shows the whole words its button would take.
    picked: askedOpen ? asked : (offer?.span ?? null),
    /** Room to scroll the last words clear of the sheet over them; null in a window, which has no sheets. */
    room: phone ? { height: covered ? SHEET_ROOM : 0 } : null,
    offer: offer && {
      at: offer.at,
      take: () => {
        rootRef.current?.ownerDocument.getSelection()?.removeAllRanges();
        take(offer.span, offer.anchor);
      },
    },
    handlers: pickable ? { onClick, onKeyDown } : {},
  };
}
