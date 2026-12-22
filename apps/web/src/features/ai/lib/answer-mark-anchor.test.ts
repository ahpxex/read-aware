import { expect, test } from "bun:test";
import { answerMarkAnchor, locateAnswerMark, rehypeAnswerMarks, type DrawnAnswerMark } from "./answer-mark-anchor";

const reply = "The gate marks a threshold.\n\nLater, the gate returns: the gate is open in winter.";

test("a marked passage is found again by its words and context, whatever the whitespace", () => {
  const from = reply.indexOf("the gate is open");
  const anchor = answerMarkAnchor(reply, from, from + "the gate is open".length, 64)!;
  expect(anchor.quote).toBe("the gate is open");
  // Rendered as one block on another device: the paragraph break is gone, a space doubled.
  const elsewhere = "The gate marks a threshold. Later,  the gate returns: the gate is open in winter.";
  const found = locateAnswerMark(elsewhere, anchor)!;
  expect(elsewhere.slice(found.from, found.to)).toBe("the gate is open");
});

test("among repeats of the same words, the context picks the marked one", () => {
  const from = reply.indexOf("the gate returns");
  const anchor = answerMarkAnchor(reply, from, from + "the gate".length, 64)!;
  const found = locateAnswerMark(reply, anchor)!;
  expect(found.from).toBe(from);
  // With no context to tell them apart, the occurrence nearest where it began.
  const bare = { ...anchor, prefix: "", suffix: "" };
  expect(locateAnswerMark(reply, bare)!.from).toBe(from);
});

test("a part's edge cuts the context short, but what is there must agree", () => {
  // The device that streamed the reply renders its second paragraph as a part of its own.
  const part = "Later, the gate returns: the gate is open in winter.";
  const from = reply.indexOf("Later");
  const anchor = answerMarkAnchor(reply, from, from + "Later".length, 64)!;
  expect(anchor.prefix.endsWith("threshold.\n\n")).toBe(true);
  expect(locateAnswerMark(part, anchor)).toEqual({ from: 0, to: 5 });
  // The same words with other words before them are another passage.
  expect(locateAnswerMark("Earlier. Later, the gate returns", anchor)).toBeNull();
  expect(locateAnswerMark(reply, { ...anchor, quote: "not in the reply" })).toBeNull();
});

test("only words are marked: a range of whitespace stores nothing", () => {
  expect(answerMarkAnchor(reply, 27, 29, 64)).toBeNull();
});

test("the rehype step wraps the marked words in each text node they cross", () => {
  // <p>The <strong>gate</strong> marks a threshold.</p>
  const tree = {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "p",
        properties: {},
        children: [
          { type: "text", value: "The " },
          { type: "element", tagName: "strong", properties: {}, children: [{ type: "text", value: "gate" }] },
          { type: "text", value: " marks a threshold." },
        ],
      },
    ],
  };
  const text = "The gate marks a threshold.";
  const from = text.indexOf("gate marks");
  const mark: DrawnAnswerMark = {
    ...answerMarkAnchor(text, from, from + "gate marks".length, 64)!,
    id: "k1",
    color: "yellow",
    style: "underline",
  };
  rehypeAnswerMarks({ marks: [mark, { ...mark, id: "k2", quote: "elsewhere" }] })(tree as never);
  const p = tree.children[0]!;
  const markEl = (value: string) => ({
    type: "element",
    tagName: "mark",
    properties: { className: ["ra-answer-mark"], dataAnswerMark: "k1", dataColor: "yellow", dataStyle: "underline" },
    children: [{ type: "text", value }],
  });
  expect(p.children).toEqual([
    { type: "text", value: "The " },
    { type: "element", tagName: "strong", properties: {}, children: [markEl("gate")] },
    markEl(" marks"),
    { type: "text", value: " a threshold." },
  ] as never);
});
