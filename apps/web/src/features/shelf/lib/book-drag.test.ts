import { expect, test } from "bun:test";
import { mergeDropMembers } from "./book-drag";

test("a book dropped on another book gathers both, the target first", () => {
  expect(mergeDropMembers("target", ["dragged"])).toEqual(["target", "dragged"]);
});

test("a selection dropped on a book outside it gathers them all, once each", () => {
  expect(mergeDropMembers("target", ["a", "b", "a"])).toEqual(["target", "a", "b"]);
});

test("a book dropped on itself does nothing", () => {
  expect(mergeDropMembers("target", ["target"])).toBeNull();
});

test("a selection dropped on one of its own members does nothing", () => {
  expect(mergeDropMembers("b", ["a", "b", "c"])).toBeNull();
});

test("a drag carrying nothing does nothing", () => {
  expect(mergeDropMembers("target", [])).toBeNull();
});
