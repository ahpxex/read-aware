import { expect, test } from "bun:test";
import { markdownPlainText } from "./markdown-plain-text";

test("a reply reads as its words on one line", () => {
  expect(
    markdownPlainText(
      "## Why\n\nGoals set the direction, but **systems** decide [the outcome](https://example.com).\n\n- `habits`\n- votes\n\n<span>raw</span>\n\n![A chart](x.png)",
    ),
  ).toBe("Why Goals set the direction, but systems decide the outcome. habits votes raw A chart");
  expect(markdownPlainText("")).toBe("");
});
