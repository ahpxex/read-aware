import { expect, test } from "bun:test";
import { prose, typewriterMarks } from "./check-copy-punctuation";

test("typewriter marks are found in any language", () => {
  expect(typewriterMarks(`It's "done"...`, false)).toEqual([
    "straight double quote",
    "straight apostrophe",
    "three full stops",
  ]);
  expect(typewriterMarks("l'été", false)).toEqual(["straight apostrophe"]);
  expect(typewriterMarks("打开“启动时”", true)).toEqual(["Western quotes in Chinese (use 「」)"]);
});

test("typographic marks pass", () => {
  expect(typewriterMarks("It’s “done”…", false)).toEqual([]);
  expect(typewriterMarks("打开「启动时」……", true)).toEqual([]);
});

test("code in a Markdown text is not copy", () => {
  const text = 'Pass `"x"` or "*":\n\n```ts\nconst a = { ...b, c: "it\'s" };\n```\n\n[API](/a"b) It’s “set”.';
  expect(typewriterMarks(prose(text), false)).toEqual([]);
  expect(typewriterMarks(prose("It's `set`"), false)).toEqual(["straight apostrophe"]);
  expect(prose('{\n  "id": "x"\n}')).toBe("");
});
