import { UNDERLINE_STROKE, type Highlight, type Note } from "@/features/annotations";
import { type CfiSpan, cfiSpan, cfiSpansOverlap } from "@/features/library";
import type { FoliateAnnotation, FoliateDrawAnnotationDetail, FoliateView } from "./foliate-engine";
import { loadDrawFns } from "./foliate-engine";
import { type Box, disjointUnion } from "./box-union";

const SVG_NS = "http://www.w3.org/2000/svg";
const NAVIGATOR_OVERLAY_PREFIX = "read-aware:navigator:";

const navigatorOverlayKey = (cfiRange: string) => `${NAVIGATOR_OVERLAY_PREFIX}${cfiRange}`;
const NOTE_OVERLAY_PREFIX = "read-aware:note:";
/** A noted passage's dashed line has its own overlay layer, so it shows beside
 *  a highlight or underline on the same range instead of giving way to it. */
export const noteOverlayKey = (cfiRange: string) => `${NOTE_OVERLAY_PREFIX}${cfiRange}`;

/**
 * A passage the reader asked the AI about: the question and its answers are
 * a note on those words (see `features/ai/lib/conversation-notes.ts`), so the
 * passage shows the note's dashed line and opens the note card.
 */
export type AskedPassage = { type: "asked"; id: string; cfiRange: string; text: string; chapterHref: string | null };

/** Everything the reader draws for a book's stored input: marks, notes, asked passages. */
export type ReaderMarkItem = Highlight | Note | AskedPassage;

/** A note's marks are neutral stone — quietly distinct from the mark colors. */
const NOTE_STROKE = "#78716c";

/** The text-unit mode's resting wash — monochrome stone, not a mark color,
 *  so it can't be mistaken for a saved highlight. */
const NAVIGATOR_FILL = "#a8a29e";

/**
 * Solid fills handed to foliate's overlayer for highlights. The overlayer applies
 * its own ~0.3 opacity, so a solid color reads as a soft highlight (passing the
 * translucent swatch rgba would double up and look washed out).
 */
const HIGHLIGHT_FILL: Record<Highlight["color"], string> = {
  yellow: "#facc15",
  green: "#4ade80",
  blue: "#60a5fa",
  pink: "#fb7185",
};

/**
 * Where the lines under marked words run, as the distance of their middle from
 * the text's own box, in the direction the next line of text lies. That box
 * reaches down to the font's descent, so a line whose edge starts at it clears
 * the tails of g, p and y and the foot of a Chinese character in any font and
 * size, and stays within the leading above the next line.
 */
const UNDERLINE_WIDTH = 2.5;
const UNDERLINE_OFFSET = UNDERLINE_WIDTH / 2;
const NOTE_WIDTH = 1.75;
const NOTE_OFFSET = NOTE_WIDTH / 2;
/** Where a noted passage shares words with an underlined one, its line runs a step past the underline. */
const NOTE_BELOW_UNDERLINE_OFFSET = 4;

/** How far the line of each style reaches past the text: a press there is a press on the mark. */
const LINE_REACH: Record<string, number> = {
  underline: UNDERLINE_OFFSET + UNDERLINE_WIDTH / 2,
  "noted-underline": UNDERLINE_OFFSET + UNDERLINE_WIDTH / 2,
  note: NOTE_OFFSET + NOTE_WIDTH / 2,
  "note-below-underline": NOTE_BELOW_UNDERLINE_OFFSET + NOTE_WIDTH / 2,
};

const isVertical = (writingMode: string) => /^(vertical|sideways)-/.test(writingMode);

/** One line `offset` past each box: under horizontal text, to the right of a vertical column. */
export function markLines(
  rects: Iterable<Pick<DOMRect, "left" | "top" | "right" | "bottom" | "width" | "height">>,
  offset: number,
  writingMode = "horizontal-tb",
): { x1: number; y1: number; x2: number; y2: number }[] {
  const vertical = isVertical(writingMode);
  const lines = [];
  for (const rect of rects) {
    if (rect.width < 1 || rect.height < 1) continue;
    // The round caps make up what is left off at either end.
    if (vertical) {
      const x = rect.right + offset;
      lines.push({ x1: x, y1: rect.top + 0.75, x2: x, y2: rect.bottom - 0.75 });
    } else {
      const y = rect.bottom + offset;
      lines.push({ x1: rect.left + 0.75, y1: y, x2: rect.right - 0.75, y2: y });
    }
  }
  return lines;
}

function appendLines(group: SVGGElement, lines: ReturnType<typeof markLines>): SVGGElement {
  for (const ends of lines) {
    const line = document.createElementNS(SVG_NS, "line");
    for (const [name, value] of Object.entries(ends)) line.setAttribute(name, String(value));
    group.append(line);
  }
  return group;
}

/**
 * Custom underline for the `draw-annotation` event, in place of foliate's blunt
 * filled rule. A thin, round-capped, slightly translucent stroke sitting just
 * under the text reads as a quiet hand-drawn underline rather than a solid bar.
 * Runs in the app's document context (where the overlay SVG lives).
 */
function drawUnderline(
  rects: Iterable<DOMRect>,
  options: { color?: string; writingMode?: string; dashed?: boolean } = {},
): SVGGElement {
  const { color = UNDERLINE_STROKE.yellow, writingMode, dashed = false } = options;
  const group = document.createElementNS(SVG_NS, "g");
  group.setAttribute("fill", "none");
  group.setAttribute("stroke", color);
  group.setAttribute("stroke-width", String(UNDERLINE_WIDTH));
  group.setAttribute("stroke-linecap", "round");
  // An underline with notes on its words is the same rule, dashed: one line
  // that says both "marked" and "noted".
  if (dashed) group.setAttribute("stroke-dasharray", "4 4.5");
  group.style.opacity = "0.9";
  return appendLines(group, markLines(rects, UNDERLINE_OFFSET, writingMode));
}

/**
 * A noted passage: a dashed line under its whole extent, on its own layer so
 * a highlight or underline on the same words never hides it. Over an underline
 * that covers only some of its words it runs below that line, so both show.
 */
function drawNote(
  rects: Iterable<DOMRect>,
  options: { color?: string; writingMode?: string; belowUnderline?: boolean } = {},
): SVGGElement {
  const { color = NOTE_STROKE, writingMode, belowUnderline = false } = options;
  const group = document.createElementNS(SVG_NS, "g");
  group.setAttribute("fill", "none");
  group.setAttribute("stroke", color);
  group.setAttribute("stroke-width", String(NOTE_WIDTH));
  group.setAttribute("stroke-linecap", "round");
  group.setAttribute("stroke-dasharray", "3 3.5");
  return appendLines(group, markLines(rects, belowUnderline ? NOTE_BELOW_UNDERLINE_OFFSET : NOTE_OFFSET, writingMode));
}

/** How strongly the focus veil washes the surrounding text toward the page
 *  color. Tuned visually: context stays readable, the resting unit just
 *  reads a clear step brighter. */
const VEIL_OPACITY = "0.6";
/** The veil's outer bounds — far past any section's layout, so one fixed
 *  path covers the whole overlay without measuring it. */
const VEIL_EXTENT = 1e6;

/** Add breathing room only on the block axis. A following sentence can start
 * exactly at `rect.right`, so inline padding would wash its first glyph too. */
export function navigatorLineBox(
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  blockPadding: number,
  writingMode = "horizontal-tb",
): { x: number; y: number; width: number; height: number } {
  if (isVertical(writingMode)) {
    return {
      x: rect.left - blockPadding,
      y: rect.top,
      width: rect.width + blockPadding * 2,
      height: rect.height,
    };
  }
  return {
    x: rect.left,
    y: rect.top - blockPadding,
    width: rect.width,
    height: rect.height + blockPadding * 2,
  };
}

/**
 * The dimming veil around the active unit: one page-toned translucent path
 * covering everything except windows over the unit's line boxes. The
 * overlay SVG paints above the text, so the fill reads as the text fading into
 * the page. Windows are cut with counterclockwise subpaths under the nonzero
 * fill rule, one per piece of the boxes' union: two windows over the same
 * spot would wind the fill back to −1 — still nonzero, so filled — and veil
 * that text again (as would fill-rule="evenodd").
 */
function drawNavigatorVeil(rects: readonly Box[], color: string, writingMode: string): SVGPathElement {
  let d = `M ${-VEIL_EXTENT} ${-VEIL_EXTENT} H ${VEIL_EXTENT} V ${VEIL_EXTENT} H ${-VEIL_EXTENT} Z`;
  const windows = rects.map((rect) => {
    const { x, y, width, height } = navigatorLineBox(rect, 2, writingMode);
    return { left: x, top: y, width, height };
  });
  for (const { left, top, width, height } of disjointUnion(windows)) {
    d += ` M ${left} ${top} v ${height} h ${width} v ${-height} Z`;
  }
  const veil = document.createElementNS(SVG_NS, "path");
  veil.setAttribute("d", d);
  veil.setAttribute("fill", color);
  veil.setAttribute("fill-rule", "nonzero");
  veil.style.opacity = VEIL_OPACITY;
  return veil;
}

/**
 * The text-unit mode's current-target wash: soft rounded rects behind the
 * text. Deliberately quieter than a highlight (lower opacity, stone tint) —
 * it marks a reading position, not saved content. When a veil color is given
 * (the reader's page color), everything around the unit is additionally
 * washed toward the page so the resting unit carries the focus.
 */
function drawNavigatorTarget(
  rects: Iterable<DOMRect>,
  options: { color?: string; writingMode?: string } = {},
): SVGGElement {
  const { color: veilColor, writingMode = "horizontal-tb" } = options;
  const group = document.createElementNS(SVG_NS, "g");
  const lineRects = Array.from(rects).filter((rect) => rect.width >= 1);
  // No line boxes to spare; drawing the veil would dim the target itself.
  if (veilColor && lineRects.length) {
    group.append(drawNavigatorVeil(lineRects, veilColor, writingMode));
  }
  const wash = document.createElementNS(SVG_NS, "g");
  wash.setAttribute("fill", NAVIGATOR_FILL);
  wash.style.opacity = "0.25";
  for (const rect of lineRects) {
    const box = navigatorLineBox(rect, 1, writingMode);
    const el = document.createElementNS(SVG_NS, "rect");
    el.setAttribute("x", String(box.x));
    el.setAttribute("y", String(box.y));
    el.setAttribute("width", String(box.width));
    el.setAttribute("height", String(box.height));
    el.setAttribute("rx", "3");
    wash.append(el);
  }
  group.append(wash);
  return group;
}

function toFoliateAnnotation(highlight: Highlight): FoliateAnnotation | null {
  if (!highlight.cfiRange) return null;
  const isUnderline = highlight.style === "underline";
  const color = isUnderline
    ? (UNDERLINE_STROKE[highlight.color] ?? UNDERLINE_STROKE.yellow)
    : (HIGHLIGHT_FILL[highlight.color] ?? HIGHLIGHT_FILL.yellow);
  return {
    value: highlight.cfiRange,
    color,
    id: highlight.id,
    style: isUnderline ? "underline" : "highlight",
  };
}

/** The section each mark's CFI lies in, per view: a book's marks are placed once, not on every section load. */
const markSections = new WeakMap<FoliateView, Map<string, number | null>>();
function sectionOfMark(view: FoliateView, cfi: string): number | null {
  let sections = markSections.get(view);
  if (!sections) markSections.set(view, (sections = new Map()));
  let index = sections.get(cfi);
  if (index === undefined) {
    try {
      index = view.resolveCFI(cfi).index;
    } catch {
      // Unresolvable here: drawing it would fail the same way, so it is never drawn.
      index = null;
    }
    sections.set(cfi, index);
  }
  return index;
}

/**
 * Draw stored marks after a section's overlay is (re)created, by the same
 * rules live reconciliation uses (`marksFor`): the first mark on a range, its
 * underline dashed when the range has notes, a note line where no underline
 * shows them. Only marks in `sections` are drawn, the sections whose overlays
 * exist: a book with thousands of marks does not resolve them all again for
 * every section the reader loads.
 */
export function applyAnnotationMarks(
  view: FoliateView,
  highlights: Highlight[],
  notes: Note[],
  sections: ReadonlySet<number>,
  asked: readonly AskedPassage[] = [],
): void {
  for (const mark of marksFor([...highlights, ...notes, ...asked]).values()) {
    const index = sectionOfMark(view, mark.value);
    if (index === null || !sections.has(index)) continue;
    void view.addAnnotation(mark).catch(() => {
      // CFI may not resolve in the current layout — foliate ignores it.
    });
  }
}

export function removeHighlight(view: FoliateView, cfiRange: string): void {
  void view.deleteAnnotation({ value: cfiRange }).catch(() => {
    // Ignore removal errors (e.g. section not currently rendered).
  });
}

/** A note's dashed line, on its own layer beside whatever marks the same words. */
function noteMark(note: Note | AskedPassage): FoliateAnnotation | null {
  if (!note.cfiRange) return null;
  return {
    value: note.cfiRange,
    overlayKey: noteOverlayKey(note.cfiRange),
    id: note.id,
    color: NOTE_STROKE,
    style: "note",
  };
}

/** Whether a range shares words with any of the underlined ones. Each CFI is
 *  read once, and only ranges of one section are compared. */
function underlineFinder(underlined: Iterable<string>): (cfiRange: string) => boolean {
  const sectionOf = (cfi: string) => cfi.slice(0, cfi.indexOf("!"));
  const sections = new Map<string, CfiSpan[]>();
  for (const cfi of underlined) {
    const span = cfiSpan(cfi);
    if (!span) continue;
    const spans = sections.get(sectionOf(cfi));
    if (spans) spans.push(span);
    else sections.set(sectionOf(cfi), [span]);
  }
  return (cfiRange) => {
    const spans = sections.get(sectionOf(cfiRange));
    const own = spans && cfiSpan(cfiRange);
    return !!own && spans.some((span) => cfiSpansOverlap(span, own));
  };
}

const isNoted = (item: ReaderMarkItem): item is Note | AskedPassage => item.type === "note" || item.type === "asked";

/** The marks each anchored range shows for a set of stored annotations, keyed
 *  by overlay: a highlight or underline owns its range's mark. A noted range —
 *  a note on it, or a question asked about it — shows that in the mark when it
 *  is an underline — the underline turns dashed — and otherwise with a dashed
 *  line of its own, on its own layer (a highlight's fill has no line to dash),
 *  below any underline that covers some of the same words.
 *  Notes and questions on the same words share the one line. */
function marksFor(items: ReadonlyArray<ReaderMarkItem>): Map<string, FoliateAnnotation> {
  const noted = new Set(items.filter((item) => isNoted(item) && item.cfiRange).map((item) => item.cfiRange as string));
  const marks = new Map<string, FoliateAnnotation>();
  for (const item of items) {
    if (item.type !== "highlight") continue;
    const mark = toFoliateAnnotation(item);
    if (!mark || marks.has(mark.value)) continue;
    marks.set(
      mark.value,
      mark.style === "underline" && noted.has(mark.value) ? { ...mark, style: "noted-underline" } : mark,
    );
  }
  const overlapsUnderline = underlineFinder(
    [...marks.values()].filter((mark) => mark.style !== "highlight").map((mark) => mark.value),
  );
  for (const item of items) {
    if (!isNoted(item) || !item.cfiRange) continue;
    if (marks.get(item.cfiRange)?.style === "noted-underline") continue;
    const mark = noteMark(item);
    if (!mark || marks.has(mark.overlayKey!)) continue;
    marks.set(mark.overlayKey!, overlapsUnderline(mark.value) ? { ...mark, style: "note-below-underline" } : mark);
  }
  return marks;
}

const sameMark = (a: FoliateAnnotation | undefined, b: FoliateAnnotation) =>
  !!a &&
  a.value === b.value &&
  a.overlayKey === b.overlayKey &&
  a.id === b.id &&
  a.color === b.color &&
  a.style === b.style;

/** Bring the drawn marks from `previous` to `next`: remove anchors that lost
 *  their mark, paint anchors whose mark is new or changed, and leave unchanged
 *  marks alone. Each engine paint resolves a CFI and redraws, so a book with
 *  many marks must not repaint them all for one new highlight; documents that
 *  load later receive every mark through overlay recreation instead. */
export async function reconcileAnnotationMarks(
  view: Pick<FoliateView, "addAnnotation" | "deleteAnnotation">,
  previous: ReadonlyArray<ReaderMarkItem>,
  next: ReadonlyArray<ReaderMarkItem>,
  signal: AbortSignal,
  report: (error: unknown) => void,
): Promise<void> {
  const drawn = marksFor(previous),
    desired = marksFor(next);
  for (const [key, mark] of drawn) {
    if (signal.aborted) return;
    if (!desired.has(key)) {
      try {
        await view.deleteAnnotation(
          mark.overlayKey ? { value: mark.value, overlayKey: mark.overlayKey } : { value: mark.value },
        );
      } catch (error) {
        if (!signal.aborted) report(error);
      }
    }
  }
  for (const [key, mark] of desired) {
    if (signal.aborted) return;
    if (sameMark(drawn.get(key), mark)) continue;
    try {
      await view.addAnnotation(mark);
    } catch (error) {
      if (!signal.aborted) report(error);
    }
  }
}

/**
 * Draw the active text unit's wash at `cfiRange`, plus,
 * when `veilColor` (the reader's page color) is given, the dimming veil over
 * everything else. Rendered through the same overlayer as marks, so it follows
 * the text through page turns, scrolling, and re-layout for free.
 */
export function applyNavigatorHighlight(view: FoliateView, cfiRange: string, veilColor?: string): void {
  void view
    .addAnnotation({
      value: cfiRange,
      overlayKey: navigatorOverlayKey(cfiRange),
      style: "navigator",
      color: veilColor,
    })
    .catch(() => {
      // CFI may not resolve in the current layout — foliate ignores it.
    });
}

export function removeNavigatorHighlight(view: FoliateView, cfiRange: string): void {
  void view.deleteAnnotation({ value: cfiRange, overlayKey: navigatorOverlayKey(cfiRange) }).catch(() => {
    // Ignore removal errors (e.g. section not currently rendered).
  });
}

/**
 * Wire the `draw-annotation` event once per view so foliate paints each
 * annotation by style: a filled highlight, a solid underline rule, a dashed
 * note marker, or the text-unit mode's wash. Must be registered before any
 * annotations are added.
 */
export async function registerHighlightDrawing(view: FoliateView): Promise<void> {
  const { highlight } = await loadDrawFns();
  view.addEventListener("draw-annotation", (event) => {
    const detail = (event as CustomEvent<FoliateDrawAnnotationDetail>).detail;
    const style = detail.annotation.style;
    const drawFn =
      style === "underline"
        ? drawUnderline
        : style === "noted-underline"
          ? (rects: Iterable<DOMRect>, options: { color?: string; writingMode?: string }) =>
              drawUnderline(rects, { ...options, dashed: true })
          : style === "note"
            ? drawNote
            : style === "note-below-underline"
              ? (rects: Iterable<DOMRect>, options: { color?: string; writingMode?: string }) =>
                  drawNote(rects, { ...options, belowUnderline: true })
              : style === "navigator"
                ? drawNavigatorTarget
                : highlight;
    const container = detail.range.commonAncestorContainer;
    const element = container.nodeType === Node.ELEMENT_NODE ? (container as Element) : container.parentElement;
    const writingMode = element ? detail.doc.defaultView?.getComputedStyle(element).writingMode : undefined;
    detail.draw(drawFn, { color: detail.annotation.color, writingMode, reach: LINE_REACH[style ?? ""] });
  });
}
