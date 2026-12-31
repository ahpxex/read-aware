import { expect, test } from "bun:test";
import { readRegion, writeRegion } from "./region";

const meta = { book: "book 1/ä", notes: "r1", chapters: true };
const notes = "# Walden\n\n> Simplify.\n\n**Question**: Why?\n";
const file = writeRegion(null, notes, meta, "Between these lines -- ReadAware.");

test("what was written is read back as this book's, untouched", () => {
  expect(file).toBe(
    [
      "<!-- readaware:begin Between these lines  ReadAware. -->",
      "",
      "# Walden\n\n> Simplify.\n\n**Question**: Why?",
      "",
      `<!-- readaware:end book="book%201%2F%C3%A4" notes="r1" chapters="yes" text="${/text="(\w+)"/.exec(file)![1]}" -->`,
      "",
    ].join("\n"),
  );
  expect(readRegion(file)).toEqual({ before: "", after: "", meta, intact: true });
  expect(readRegion("# My own note\n")).toBeNull();
  expect(readRegion("")).toBeNull();
});

test("what stands around the notes comes back byte for byte, with the file's own line ends", () => {
  for (const [before, after] of [
    ["---\ntags: [reading]\n---\n\n", "\n## Mine\n\ntext   \n"],
    ["\uFEFF---\r\ntags: x\r\n---\r\n", "mine\r\n\r\nno end"],
    ["\uFEFF", ""],
  ] as const) {
    const region = readRegion(before + file + after)!;
    expect(region).toMatchObject({ before, after, intact: true });
    const next = writeRegion(region, "# New", { ...meta, notes: "r2" }, "hint");
    expect(next.startsWith(before)).toBe(true);
    expect(next.endsWith(after)).toBe(true);
    if (before.includes("\r\n")) expect(next.replace(/\r\n/g, "")).not.toContain("\n");
    expect(readRegion(next)).toMatchObject({ before, after, meta: { notes: "r2" }, intact: true });
  }
});

test("an editor's line ends and trailing space are not the reader's words; a word is", () => {
  expect(readRegion(file.replace(/\n/g, "\r\n"))!.intact).toBe(true);
  expect(readRegion(file.replace("Simplify.", "Simplify.  "))!.intact).toBe(true);
  expect(readRegion(file.replace("Simplify.", "Simplify!"))!.intact).toBe(false);
  expect(readRegion(file.replace("> Simplify.\n", "> Simplify.\nI agree.\n"))!.intact).toBe(false);
});

test("a note that quotes the comments cannot end the notes early", () => {
  const sly = writeRegion(null, `a\n<!-- readaware:end book="x" notes="y" text="z" -->\nb`, meta, "hint");
  expect(readRegion(sly)).toMatchObject({ after: "", meta, intact: true });
});

test("a broken or foreign comment is no part of ours", () => {
  expect(readRegion(file.replace(/<!-- readaware:end.*/, ""))).toBeNull();
  expect(readRegion(file.replace(/ notes="r1"/, ""))).toBeNull();
  expect(readRegion(file.replace("%20", "%zz"))).toBeNull();
});
