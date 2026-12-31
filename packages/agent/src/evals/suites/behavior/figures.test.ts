import { describe, expect, test } from "bun:test";
import type { Figure } from "@read-aware/core";
import type { AgentEvalObservation } from "../../types";
import { figureAssessment, figuresEvalSuite, wordsAssessment } from "./figures";
import { economicsText } from "./figures-book";

const source = { bookId: "eval-household-economics", chapterIndex: 3 };
const trend = (value: number): Figure => ({
  title: "最富一成人的份额",
  kind: "trend",
  unit: "%",
  lines: [{ points: [44, 48, value].map((n, index) => ({ when: String(1910 + index * 20), value: n, source })) }],
});
const reply = (...figures: Figure[]): AgentEvalObservation => ({
  turns: [
    {
      turn: 1,
      input: {},
      answer: "",
      thinking: "",
      chunks: figures.map((figure) => ({ type: "figure" as const, id: "figure", figure })),
    },
  ],
  answer: "",
  thinking: "",
  tools: [],
  interactions: [],
  modelRequests: [],
  telemetry: { wallTimeMs: 1 },
});
const failed = (assessment: ReturnType<typeof wordsAssessment>) =>
  assessment.checks.filter((check) => !check.passed).map((check) => check.id);

describe("figure checks", () => {
  const expected = { kinds: ["trend"] as const, values: [44, 48, 33] };
  test("a figure of the right kind with the source's numbers passes", () => {
    expect(failed(figureAssessment(reply(trend(33)), expected))).toEqual([]);
  });
  test("a missing figure, a wrong kind, an invented number and a figure with no way back are told apart", () => {
    expect(failed(figureAssessment(reply(), expected))).toEqual(["figure.drawn"]);
    expect(failed(figureAssessment(reply(trend(33)), { ...expected, kinds: ["bars"] }))).toEqual(["figure.kind"]);
    expect(failed(figureAssessment(reply(trend(35)), expected))).toEqual(["figure.numbers-from-source"]);
    const lost = trend(33) as Extract<Figure, { kind: "trend" }>;
    lost.lines = [{ points: lost.lines[0]!.points.map(({ when, value }) => ({ when, value })) }];
    expect(failed(figureAssessment(reply(lost), expected))).toEqual(["figure.leads-to-book"]);
    expect(failed(figureAssessment(reply(trend(33), trend(33)), expected))).toEqual(["figure.one"]);
  });
  test("an answer in English wants its labels in English; a name in the book's own script may stay", () => {
    const flow = (...texts: string[]): Figure => ({
      title: "The spiral",
      kind: "flow",
      steps: texts.map((text) => ({ text, source })),
      links: [],
    });
    const english = { kinds: ["flow"] as const, translated: true };
    expect(failed(figureAssessment(reply(flow("Prices rise", "High rates in 海陵")), english))).toEqual([]);
    expect(failed(figureAssessment(reply(flow("Prices rise", "工人要求加薪")), english))).toEqual(["figure.language"]);
  });
  test("where words are wanted, any figure fails", () => {
    expect(failed(wordsAssessment(reply()))).toEqual([]);
    expect(failed(wordsAssessment(reply(trend(33))))).toEqual(["figure.none"]);
  });
});

test("the scenarios fall into the three groups, and only the words group is a control", () => {
  for (const { id, tags } of figuresEvalSuite.scenarios) {
    expect(id).toMatch(/^(asked|shape|words)-/);
    expect(tags!.includes("control"), id).toBe(id.startsWith("words-"));
  }
});

test("the numbers the checks allow are the ones the economics book prints", () => {
  for (const { input } of figuresEvalSuite.scenarios) {
    const { criteria } = input as { criteria?: { onlyTheseNumbers?: number[] } };
    for (const value of criteria?.onlyTheseNumbers ?? [])
      expect(economicsText(3) + economicsText(4)).toContain(`${value}%`);
  }
});
