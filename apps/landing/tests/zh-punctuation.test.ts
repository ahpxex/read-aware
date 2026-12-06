import { expect, test } from "bun:test";

// Chinese copy takes full-width punctuation (，；：？！（）). A half-width mark
// beside a Chinese character, or parentheses around Chinese, is a slip; a
// thousands separator, a Markdown link target, `HTTP(S)` or `ui:themes`
// inside the copy is not. The app checks its own Chinese catalogs the same way.
/** A Chinese character or a full-width mark: what a half-width mark must not touch. */
const WIDE = "[\\p{Script=Han}，。、；：？！「」『』（）《》〈〉【】…—]";
const MISPLACED = new RegExp(`(?<=${WIDE} ?)[,;:?!]|[,;:?!](?= ?${WIDE})|\\([^()]*\\p{Script=Han}[^()]*\\)`, "gu");

function strings(value: unknown, path: string): [string, string][] {
  if (typeof value === "string") return [[path, value]];
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => strings(child, `${path}.${key}`));
}

test("Chinese site and docs resources use full-width punctuation", async () => {
  const slips: string[] = [];
  for (const file of ["zh.site.json", "zh.docs.json", "zh-hant.site.json", "zh-hant.docs.json"]) {
    const resource: unknown = await Bun.file(new URL(`../src/i18n/resources/${file}`, import.meta.url)).json();
    for (const [key, text] of strings(resource, file)) {
      for (const match of text.matchAll(MISPLACED))
        slips.push(`${key}: …${text.slice(Math.max(0, match.index - 8), match.index + match[0].length + 8)}…`);
    }
  }
  expect(slips).toEqual([]);
});
