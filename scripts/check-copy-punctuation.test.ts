import { expect, test } from "bun:test";
import { typewriterMarks } from "./check-copy-punctuation";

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
