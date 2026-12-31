/**
 * What holds for every figure, whatever is in it and however wide the reply:
 * no word is lost, nothing named covers another, nothing leaves the width,
 * and the same figure is drawn the same way each time.
 */
import { expect, test } from "bun:test";
import fc from "fast-check";
import { DRAWN_FIGURE_KINDS, FIGURE_CURVE_SHAPES, type DrawnFigure, type FigureLink } from "@read-aware/core";
import { FIGURE_SAMPLES } from "@/features/ai/components/figures/figure-samples";
import { layoutFigure, type Drawing, type Layout } from ".";
import { overlap, wrap, type Mark } from "./drawing";
import { measureByRule } from "./measure";
import { ticks } from "./plots";

const room = (width: number): Layout => ({ width, size: 13, measure: measureByRule, number: String });
const bare = (text: string) => text.replace(/\s/gu, "");
const wordsOf = (marks: readonly Mark[]) => bare(marks.map((mark) => (mark.type === "text" ? mark.text : "")).join(""));

/** Labels as models write them: a few words of Latin, Chinese or Korean, with their punctuation. */
const label = fc
  .array(
    fc.constantFrom(
      "price",
      "Kapital",
      "international",
      "of",
      "1929",
      "需求",
      "《资本论》",
      "，工资",
      "가격",
      "–",
      "(new)",
    ),
    { minLength: 1, maxLength: 6 },
  )
  .map((words) => words.join(" "));
const labels = (min: number, max: number) => fc.uniqueArray(label, { minLength: min, maxLength: max });
const linksAmong = (count: number, max: number) =>
  fc
    .uniqueArray(fc.tuple(fc.nat(count - 1), fc.nat(count - 1)), { selector: ([a, b]) => `${a} ${b}`, maxLength: max })
    .chain((pairs) =>
      fc.tuple(
        ...pairs
          .filter(([from, to]) => from !== to)
          .map(([from, to]) =>
            fc
              .option(label, { nil: undefined })
              .map((text): FigureLink => ({ from, to, ...(text ? { label: text } : {}) })),
          ),
      ),
    );
const amount = fc.integer({ min: -5000, max: 5000 }).map((value) => value / 10);
const side = fc.constantFrom("low" as const, "high" as const);

const figure: fc.Arbitrary<DrawnFigure> = fc.oneof(
  fc.record({
    kind: fc.constant("map" as const),
    title: label,
    branches: fc.array(
      fc.record({
        text: label,
        children: fc.array(
          fc.record({ text: label, children: fc.array(fc.record({ text: label }), { maxLength: 3 }) }),
          {
            maxLength: 3,
          },
        ),
      }),
      { minLength: 1, maxLength: 5 },
    ),
  }),
  fc.record({
    kind: fc.constant("timeline" as const),
    title: label,
    events: fc.array(fc.record({ when: label, text: label, detail: fc.option(label, { nil: undefined }) }), {
      minLength: 3,
      maxLength: 8,
    }),
  }),
  labels(2, 8).chain((names) =>
    fc.record({
      kind: fc.constant("relations" as const),
      title: label,
      people: fc.constant(names.map((text, index) => ({ text, ...(index ? {} : { main: true }) }))),
      links: linksAmong(names.length, 12),
    }),
  ),
  labels(3, 10).chain((names) =>
    fc.record({
      kind: fc.constant("flow" as const),
      title: label,
      steps: fc.constant(names.map((text) => ({ text }))),
      links: linksAmong(names.length, 14),
    }),
  ),
  fc.record({
    kind: fc.constant("bars" as const),
    title: label,
    unit: fc.constantFrom("%", "$", "hours"),
    bars: fc.array(fc.record({ text: label, value: amount }), { minLength: 2, maxLength: 8 }),
  }),
  fc.record({
    kind: fc.constant("trend" as const),
    title: label,
    lines: fc.array(
      fc.record({
        name: label,
        points: fc.uniqueArray(fc.record({ when: fc.integer({ min: 1700, max: 2030 }).map(String), value: amount }), {
          selector: (point) => point.when,
          minLength: 2,
          maxLength: 12,
        }),
      }),
      { minLength: 1, maxLength: 4 },
    ),
  }),
  labels(1, 4).chain((names) =>
    fc.record({
      kind: fc.constant("curves" as const),
      title: label,
      x: label,
      y: label,
      curves: fc.tuple(
        ...names.map((text) =>
          fc.record({
            text: fc.constant(text),
            shape: fc.constantFrom(...FIGURE_CURVE_SHAPES),
            shift: fc.constantFrom(undefined, "left" as const, "right" as const, "up" as const, "down" as const),
          }),
        ),
      ),
      crossings: linksAmong(names.length, 3),
    }),
  ),
  fc.record({
    kind: fc.constant("matrix" as const),
    title: label,
    x: fc.record({ name: label, low: label, high: label }),
    y: fc.record({ name: label, low: label, high: label }),
    cells: fc.array(fc.record({ text: label, x: side, y: side }), { minLength: 2, maxLength: 10 }),
  }),
);

/** The names in the figure that must not cover one another; a point on a line may be near the next. */
const named = (drawn: DrawnFigure, drawing: Drawing) => {
  if (drawn.kind === "trend" || drawn.kind === "curves") return [];
  const links =
    drawn.kind === "relations" || drawn.kind === "flow" ? drawn.links.filter((link) => link.label).length : 0;
  return drawing.items.slice(links);
};

function check(drawn: DrawnFigure, width: number) {
  const drawing = layoutFigure(drawn, room(width));
  expect(layoutFigure(drawn, room(width))).toEqual(drawing);
  expect(Number.isFinite(drawing.width) && Number.isFinite(drawing.height)).toBe(true);
  expect(JSON.stringify(drawing)).not.toContain("null");
  for (const mark of [...drawing.marks, ...drawing.items.flatMap((item) => item.marks)])
    if (mark.type === "path") expect(mark.d).not.toMatch(/NaN|Infinity/);
  const boxes = named(drawn, drawing);
  for (const [index, item] of boxes.entries()) {
    expect(item.box.x).toBeGreaterThanOrEqual(-1);
    expect(item.box.x + item.box.width).toBeLessThanOrEqual(drawing.width + 1);
    for (const other of boxes.slice(index + 1)) expect(overlap(item.box, other.box)).toBeLessThan(1);
  }
  return drawing;
}

test("no figure loses a word, covers a name, or is drawn differently twice", () => {
  fc.assert(
    fc.property(figure, fc.integer({ min: 260, max: 700 }), (drawn, width) => {
      const drawing = check(drawn, width);
      const said = wordsOf([...drawing.marks, ...drawing.items.flatMap((item) => item.marks)]);
      const texts =
        drawn.kind === "relations"
          ? [...drawn.people, ...drawn.links.map((link) => ({ text: link.label ?? "" }))]
          : drawn.kind === "flow"
            ? drawn.steps
            : drawn.kind === "matrix"
              ? drawn.cells
              : drawn.kind === "timeline"
                ? drawn.events
                : [];
      for (const { text } of texts) expect(said).toContain(bare(text));
    }),
    { numRuns: 400 },
  );
});

test("a figure fits the reply it is in", () => {
  for (const [name, sample] of Object.entries(FIGURE_SAMPLES))
    for (const width of [280, 312, 360, 480, 622]) {
      const drawing = check(sample, width);
      expect({ name, width, fits: drawing.width <= width + 1 }).toEqual({ name, width, fits: true });
    }
  // Every kind has a sample, so none is left out of the pictures and checks made from them.
  expect(new Set(Object.values(FIGURE_SAMPLES).map((sample) => sample.kind))).toEqual(new Set(DRAWN_FIGURE_KINDS));
});

/** Words of links that a name or another link's word lies over; the reader would have to guess them. */
const hidden = (drawn: Extract<DrawnFigure, { kind: "relations" | "flow" }>, width: number) => {
  const { items } = layoutFigure(drawn, room(width));
  const count = drawn.links.filter((link) => link.label).length;
  return items
    .slice(0, count)
    .filter((word, index) => items.slice(index + 1).some((other) => overlap(word.box, other.box) > 1))
    .map((word) => word.label);
};

test("a link's word can be read: nothing lies over it", () => {
  for (const [name, sample] of Object.entries(FIGURE_SAMPLES))
    if (sample.kind === "relations" || sample.kind === "flow")
      for (const width of [280, 312, 360, 480, 622])
        expect({ name, width, hidden: hidden(sample, width) }).toEqual({ name, width, hidden: [] });
});

const short = fc.constantFrom("father", "in love", "wants to marry", "父子", "未婚夫妻", "同住一屋", "maestro");
/** Everybody knows somebody, and a few know one more: how the people of a book mostly stand. */
const circle = fc.integer({ min: 3, max: 7 }).chain((count) =>
  fc
    .tuple(
      fc.tuple(...Array.from({ length: count - 1 }, (_, index) => fc.nat(index))),
      fc.array(fc.tuple(fc.nat(count - 1), fc.nat(count - 1)), { maxLength: 2 }),
      fc.array(short, { minLength: count + 1, maxLength: count + 1 }),
    )
    .map(([known, more, words]) => {
      const pairs = [...known.map((to, index) => [index + 1, to] as const), ...more.filter(([a, b]) => a !== b)];
      const once = pairs.filter(
        ([a, b], index) => !pairs.slice(0, index).some(([c, d]) => (a === c && b === d) || (a === d && b === c)),
      );
      return {
        kind: "relations" as const,
        title: "Who is who",
        people: Array.from({ length: count }, (_, index) => ({
          text: ["格露莘卡", "Dmitri", "伊万"][index % 3]! + index,
        })),
        links: once.map(([from, to], index): FigureLink => ({ from, to, label: words[index]! })),
      };
    }),
);
test("the words between the people of an ordinary circle are never covered", () => {
  fc.assert(
    fc.property(circle, fc.constantFrom(300, 360, 622), (drawn, width) => {
      expect(hidden(drawn, width)).toEqual([]);
    }),
    { numRuns: 300 },
  );
});

test("a line breaks between words, and between Chinese characters but not before their punctuation", () => {
  const lines = (text: string, width: number) => wrap(text, width, room(300)).lines;
  expect(lines("the price of bread", 80)).toEqual(["the price", "of bread"]);
  expect(lines("奇迹、神秘、权威", 60).every((line) => !/^[、，。]/.test(line))).toBe(true);
  expect(lines("《资本论》第一卷", 70).every((line) => !line.endsWith("《"))).toBe(true);
  expect(lines("internationalization", 60).join("")).toBe("internationalization");
});

test("an axis is marked with round numbers around its values", () => {
  expect(ticks(31, 49)).toEqual([30, 40, 50]);
  expect(ticks(0, 0.3)).toEqual([0, 0.1, 0.2, 0.3]);
  expect(ticks(-31, 4)).toEqual([-40, -20, 0, 20]);
  expect(ticks(7, 7)[0]!).toBeLessThan(7);
});
