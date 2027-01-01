import { expect, test } from "bun:test";
import { enclosingQuotationMarks } from "./quotation-marks";

/** The text as shown: without the marks that enclose it. */
function shown(text: string) {
  const marks = enclosingQuotationMarks(text);
  return marks
    ? text
        .split("")
        .filter((_, index) => index !== marks.open && index !== marks.close)
        .join("")
    : text;
}

test("a pair around the whole quotation is found, whichever marks it uses", () => {
  for (const [open, close] of ["“”", "「」", "『』", "«»", '""'])
    expect(shown(`\n${open}贪心年年都有。${close}\n`)).toBe("\n贪心年年都有。\n");
  expect(shown("“贪心年年都有”。")).toBe("贪心年年都有。");
});

test("who said it may stand in the next line", () => {
  expect(shown("“他结过两次婚。”\n——《第一卷》")).toBe("他结过两次婚。\n——《第一卷》");
});

test("a quotation inside the quotation keeps its marks", () => {
  expect(shown("“他说“来了”，就走了。”")).toBe("他说“来了”，就走了。");
  expect(shown("「他说『来了』。」")).toBe("他说『来了』。");
});

test("marks around only some of the words stay", () => {
  for (const text of [
    '"I came," he said, "I saw."',
    "“来了。”他说。“走吧。”",
    "“供给”是一条线",
    "他说“来了”",
    "“第一段\n\n“第二段。”",
    "没有引号",
    "",
  ])
    expect(shown(text)).toBe(text);
});

test("as it is written, the opening mark is not shown and then taken away", () => {
  expect(enclosingQuotationMarks("“贪心年")).toEqual({ open: 0, close: null });
  expect(enclosingQuotationMarks("“贪心年年都有。”")).toEqual({ open: 0, close: 8 });
});
