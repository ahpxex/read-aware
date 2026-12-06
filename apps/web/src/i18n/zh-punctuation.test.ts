import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";

// Chinese copy takes full-width punctuation (，；：？！（）). A half-width mark
// beside a Chinese character, or parentheses around Chinese, is a slip; a
// thousands separator, `HTTP(S)` or `sync:transport` inside the copy is not.
// The landing site checks its own Chinese resources the same way.
/** A Chinese character or a full-width mark: what a half-width mark must not touch. */
const WIDE = "[\\p{Script=Han}，。、；：？！「」『』（）《》〈〉【】…—]";
const MISPLACED = new RegExp(`(?<=${WIDE} ?)[,;:?!]|[,;:?!](?= ?${WIDE})|\\([^()]*\\p{Script=Han}[^()]*\\)`, "gu");

function strings(value: unknown, path: string): [string, string][] {
  if (typeof value === "string") return [[path, value]];
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => strings(child, `${path}.${key}`));
}

test("Chinese locale catalogs use full-width punctuation", async () => {
  const slips: string[] = [];
  for (const locale of ["zh-Hans", "zh-Hant"]) {
    const dir = new URL(`./locales/${locale}/`, import.meta.url);
    for (const file of await readdir(dir)) {
      const catalog: unknown = await Bun.file(new URL(file, dir)).json();
      for (const [key, text] of strings(catalog, `${locale}/${file}`)) {
        for (const match of text.matchAll(MISPLACED))
          slips.push(`${key}: …${text.slice(Math.max(0, match.index - 8), match.index + match[0].length + 8)}…`);
      }
    }
  }
  expect(slips).toEqual([]);
});
