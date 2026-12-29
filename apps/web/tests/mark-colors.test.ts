/**
 * The colors of the reader's marks: the ones in replies are the ones in books,
 * and every line and marked word can be read on every built-in page.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HIGHLIGHT_COLORS, NEUTRAL_STROKE, UNDERLINE_STROKE } from "@/features/annotations";
import { BUILTIN_READER_PALETTES } from "@/features/settings/lib/reader-theme";

const css = readFileSync(resolve(import.meta.dir, "../src/index.css"), "utf8");
function token(name: string): string {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(css);
  if (!match) throw new Error(`No ${name} in index.css`);
  return match[1]!.trim();
}
const opacity = Number(token("--overlayer-highlight-opacity"));

const channels = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
function luminance(color: number[]): number {
  const [r, g, b] = color.map((value) => {
    const part = value / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(one: number[], other: number[]): number {
  const [low, high] = [luminance(one), luminance(other)].sort((a, b) => a - b);
  return (high! + 0.05) / (low! + 0.05);
}

describe("mark colors", () => {
  test("a reply's marks are the book's", () => {
    for (const [name, wash] of Object.entries(HIGHLIGHT_COLORS)) {
      expect(token(`--ra-mark-${name}`)).toBe(`rgb(${channels(wash).join(" ")} / ${opacity})`);
    }
    for (const [name, line] of Object.entries(UNDERLINE_STROKE)) {
      expect(token(`--ra-mark-line-${name}`)).toBe(line);
    }
  });

  for (const [theme, page] of Object.entries(BUILTIN_READER_PALETTES)) {
    test(`on the ${theme} page every line reads at 3:1 and marked text at 4.5:1`, () => {
      const paper = channels(page.bg);
      for (const line of [...Object.values(UNDERLINE_STROKE), NEUTRAL_STROKE]) {
        expect(contrast(channels(line), paper)).toBeGreaterThanOrEqual(3);
      }
      // The book's overlay lies over the words, and tints them with their ground.
      for (const wash of Object.values(HIGHLIGHT_COLORS)) {
        const under = (color: number[]) =>
          channels(wash).map((value, index) => value * opacity + color[index]! * (1 - opacity));
        expect(contrast(under(channels(page.text)), under(paper))).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});
