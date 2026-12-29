/**
 * The lines under marked words, on random pages: any built-in font, size and
 * leading, any script, horizontal or vertical, laid out by the real engine and
 * drawn by the reader's own `draw-annotation` listener.
 *
 * What it holds: a line never runs through the letters it marks nor through
 * those of the line below, a note's line stays apart from an underline over
 * some of the same words, and a press on a line is a press on a mark. Letters
 * are measured by their ink: their boxes say nothing about a tail being covered.
 *
 * A failure prints its seed and its shrunk page; `--cases=` and `--seed=` work
 * as they do for reader-typography-fuzz.ts.
 */
import fc from "fast-check";
import type { Book } from "@foliate/book";
import type { Paginator } from "@foliate/paginator";
import type { ShowAnnotationDetail, View } from "@foliate/view";
import type { Highlight, Note } from "@/features/annotations";
import type { FoliateView } from "@/features/reader/lib/foliate-engine";
import { reconcileAnnotationMarks, registerHighlightDrawing } from "@/features/reader/lib/highlight-renderer";
import { markReaderScript } from "@/features/reader/lib/reader-document-layout";
import {
  buildReaderContentCss,
  layoutForReadingMode,
  readerLayoutAttributes,
} from "@/features/settings/lib/reader-css";
import type { ReaderSettings } from "@/features/settings/lib/reader-settings";
import { BUILTIN_READER_PALETTES } from "@/features/settings/lib/reader-theme";
import {
  presetSettings,
  type Script,
  script,
  typographyRuns,
  writing,
} from "@tests/helpers/reader-typography-arbitrary";

type Result = { name: string; passed: boolean; details?: string };

type Page = {
  settings: ReaderSettings;
  script: Script;
  vertical: boolean;
  text: string;
  /** Where the underline starts and ends and where the note over part of it does, as shares of the text. */
  cuts: [number, number, number];
};

const page: fc.Arbitrary<Page> = script.chain((name) =>
  fc.record({
    settings: presetSettings,
    script: fc.constant(name),
    vertical: name === "han" || name === "japanese" ? fc.boolean() : fc.constant(false),
    // g, j, p, q and y reach below every line, whatever syllables come up.
    text: writing(name, fc.integer({ min: 60, max: 260 })).map((words) =>
      name === "latin" ? words.replaceAll("ro", "gyp").replaceAll("lu", "jq") : words,
    ),
    cuts: fc
      .uniqueArray(fc.integer({ min: 0, max: 20 }), { minLength: 3, maxLength: 3 })
      .map((cuts) => cuts.sort((a, b) => a - b).map((cut) => cut / 20) as [number, number, number]),
  }),
);

/**
 * No built-in font has these, so the system's stands in, and its letters can
 * reach out of the box the page gives their line: there the box is the measure.
 */
const TALLER_THAN_THEIR_BOX: readonly Script[] = ["thai", "arabic"];

/** How far a rounded font box may stand from the ink it was measured by. */
const SLACK = 1;

const holds = (condition: boolean, message: string) => {
  if (!condition) throw new Error(message);
};

type Line = { box: DOMRect; inkTop: number; inkBottom: number; text: string };

/** Each line of `[from, to)` of a text: its box, and how high and low its letters reach. */
function linesOf(node: Text, from: number, to: number): Line[] {
  const doc = node.ownerDocument;
  const range = doc.createRange();
  range.setStart(node, from);
  range.setEnd(node, to);
  const context = doc.createElement("canvas").getContext("2d")!;
  const style = doc.defaultView!.getComputedStyle(node.parentElement!);
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const lines = [...range.getClientRects()]
    .filter((box) => box.width >= 1 && box.height >= 1)
    .map((box) => ({ box, text: "" }));
  const letter = doc.createRange();
  for (let index = from; index < to; index++) {
    letter.setStart(node, index);
    letter.setEnd(node, index + 1);
    const [at] = letter.getClientRects();
    const middle = at && at.left + at.width / 2;
    const line = lines.find(
      ({ box }) => at && Math.abs(box.top - at.top) < 1 && middle! >= box.left - 1 && middle! <= box.right + 1,
    );
    if (line) line.text += node.data[index];
  }
  return lines.map(({ box, text }) => {
    const ink = context.measureText(text);
    // `font-size-adjust` sizes the page's letters and not the canvas's.
    const scale = box.height / (ink.fontBoundingBoxAscent + ink.fontBoundingBoxDescent);
    return {
      box,
      text,
      inkTop: box.top + (ink.fontBoundingBoxAscent - ink.actualBoundingBoxAscent) * scale,
      inkBottom: box.bottom - (ink.fontBoundingBoxDescent - ink.actualBoundingBoxDescent) * scale,
    };
  });
}

type Rule = { x1: number; y1: number; x2: number; y2: number; half: number };

/** The lines drawn over the section, as the overlay has them. */
function rulesOf(overlay: Element): { underline: Rule[]; note: Rule[] } {
  const rules: { underline: Rule[]; note: Rule[] } = { underline: [], note: [] };
  for (const line of overlay.querySelectorAll("line")) {
    const at = (name: string) => Number(line.getAttribute(name));
    const group = line.parentElement!;
    const half = Number(group.getAttribute("stroke-width")) / 2;
    rules[group.hasAttribute("stroke-dasharray") ? "note" : "underline"].push({
      ...{ x1: at("x1"), y1: at("y1"), x2: at("x2"), y2: at("y2") },
      half,
    });
  }
  return rules;
}

async function checkPage(ViewClass: typeof View, input: Page): Promise<void> {
  const { settings, vertical, text, cuts } = input;
  const boxed = TALLER_THAN_THEIR_BOX.includes(input.script);
  const url = URL.createObjectURL(
    new Blob(
      [
        `<!doctype html><html><head><meta charset="utf-8"><style>${vertical ? "html { writing-mode: vertical-rl; }" : ""}</style></head><body><p id="marked">${text}</p></body></html>`,
      ],
      { type: "text/html" },
    ),
  );
  const book: Book = { sections: [{ id: 0, size: 100, load: () => url }], destroy: () => URL.revokeObjectURL(url) };
  const view = new ViewClass();
  view.style.cssText =
    "display:block;position:fixed;left:0;top:0;width:900px;height:1000px;opacity:0;pointer-events:none;z-index:-1";
  document.body.append(view);
  try {
    await registerHighlightDrawing(view as unknown as FoliateView);
    await view.open(book);
    view.addEventListener("load", (event) => markReaderScript((event as CustomEvent<{ doc: Document }>).detail.doc));
    const { flow } = layoutForReadingMode("paginated-single");
    const renderer = view.renderer as Paginator;
    for (const [name, value] of Object.entries({
      ...{ flow, "max-column-count": "1" },
      ...readerLayoutAttributes(settings, "paginated-single", 900, 1, 1000),
    }))
      renderer.setAttribute(name, value);
    renderer.setStyles(buildReaderContentCss(settings, { palette: BUILTIN_READER_PALETTES.warm }));
    await view.goTo(0);
    const { doc, overlayer } = renderer.getContents()[0]!;
    await doc.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

    const node = doc.getElementById("marked")!.firstChild as Text;
    const [start, middle, end] = cuts.map((cut) => Math.round(cut * node.length)) as [number, number, number];
    const cfiOf = (from: number, to: number) => {
      const range = doc.createRange();
      range.setStart(node, from);
      range.setEnd(node, to);
      return view.getCFI(0, range);
    };
    const at = "2026-12-29T12:00:00.000Z";
    const shared = { bookId: "b", text: "t", chapterHref: null, createdAt: at, updatedAt: at };
    const underlined: Highlight = {
      ...{ ...shared, id: "u", type: "highlight", color: "yellow", style: "underline" },
      cfiRange: cfiOf(0, end),
    };
    const over: Note = { ...shared, id: "n", type: "note", content: "c", cfiRange: cfiOf(start, middle) };
    const apart: Note = { ...shared, id: "m", type: "note", content: "c", cfiRange: cfiOf(end, node.length) };
    const notes = end < node.length ? [over, apart] : [over];
    await reconcileAnnotationMarks(
      view as unknown as FoliateView,
      [],
      [underlined, ...notes],
      new AbortController().signal,
      (error) => {
        throw error;
      },
    );

    const rules = rulesOf(overlayer!.element);
    const marked = linesOf(node, 0, end);
    const noted = [linesOf(node, start, middle), notes.length > 1 ? linesOf(node, end, node.length) : []].flat();
    const all = linesOf(node, 0, node.length);
    holds(rules.underline.length === marked.length, `${rules.underline.length} rules under ${marked.length} lines`);
    holds(rules.note.length === noted.length, `${rules.note.length} note lines under ${noted.length} lines`);

    const pressed: string[] = [];
    view.addEventListener("show-annotation", (event) =>
      pressed.push((event as CustomEvent<ShowAnnotationDetail>).detail.value),
    );
    const checkRule = (kind: string, rule: Rule, line: Line) => {
      const { box } = line;
      if (vertical) {
        holds(rule.x1 === rule.x2, `The ${kind} runs across its column`);
        holds(rule.x1 - rule.half >= box.right - 0.01, `The ${kind} starts ${box.right - rule.x1}px inside its column`);
        holds(Math.abs(rule.y1 - box.top) <= 1 && Math.abs(rule.y2 - box.bottom) <= 1, `The ${kind} is not as long`);
      } else {
        holds(rule.y1 === rule.y2, `The ${kind} is not level`);
        const covered = (boxed ? box.bottom : line.inkBottom) - (rule.y1 - rule.half);
        holds(covered <= SLACK, `The ${kind} covers ${covered.toFixed(1)}px of the letters of “${line.text}”`);
        holds(Math.abs(rule.x1 - box.left) <= 1 && Math.abs(rule.x2 - box.right) <= 1, `The ${kind} is not as long`);
        const next = all.find((other) => Math.abs(other.box.left - box.left) < 900 && other.box.top > box.top + 1);
        if (next) {
          const into = rule.y1 + rule.half - (boxed ? next.box.top : next.inkTop);
          holds(into <= SLACK, `The ${kind} runs ${into.toFixed(1)}px into the letters below, “${next.text}”`);
        }
      }
      pressed.length = 0;
      doc.documentElement.dispatchEvent(
        new MouseEvent("click", { bubbles: true, clientX: (rule.x1 + rule.x2) / 2, clientY: (rule.y1 + rule.y2) / 2 }),
      );
      holds(pressed.length === 1, `A press on the ${kind} opened ${pressed.length} marks`);
    };
    for (const [index, rule] of rules.underline.entries()) checkRule("underline", rule, marked[index]!);
    for (const [index, rule] of rules.note.entries()) checkRule("note's line", rule, noted[index]!);
    // Over the same line of text, the note's line lies past the underline.
    for (const [index, rule] of rules.note.entries()) {
      const across = (of: DOMRect) => (vertical ? of.right : of.bottom);
      const line = marked.findIndex(
        ({ box }) =>
          Math.abs(across(box) - across(noted[index]!.box)) < 1 &&
          (vertical
            ? box.top < noted[index]!.box.bottom && box.bottom > noted[index]!.box.top
            : box.left < noted[index]!.box.right && box.right > noted[index]!.box.left),
      );
      if (line < 0 || noted[index]!.box.width < 1) continue;
      const under = rules.underline[line]!;
      const between = vertical ? rule.x1 - under.x1 : rule.y1 - under.y1;
      // The one that only follows the underlined words keeps to its own text.
      if (index >= linesOf(node, start, middle).length) continue;
      holds(between >= rule.half + under.half, `The note's line lies ${between.toFixed(1)}px from the underline`);
    }
  } finally {
    await view.close();
    view.remove();
    await book.destroy?.();
  }
}

export async function runMarkLines(
  ViewClass: typeof View,
  env: { cases: string | null; seed: string | null },
): Promise<Result[]> {
  const name = "the lines under marked words touch no letter, stay apart and can be pressed";
  const runs = typographyRuns(60, { cases: env.cases ?? undefined, seed: env.seed ?? undefined });
  const outcome = await fc.check(
    fc.asyncProperty(page, (input) => checkPage(ViewClass, input)),
    runs,
  );
  return [
    outcome.failed
      ? { name, passed: false, details: `${String(outcome.errorInstance)}\n${fc.defaultReportMessage(outcome)}` }
      : { name, passed: true },
  ];
}
