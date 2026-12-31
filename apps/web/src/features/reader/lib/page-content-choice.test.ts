import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import type { PluginPagePlacement } from "@/features/plugins/lib/plugin-types";
import { localKV } from "@/platform/local-store";
import {
  choosePageContent,
  pageContentChoiceStore,
  pageContentPlacements,
  preferredPlacement,
} from "./page-content-choice";

// localKV falls back to localStorage outside Tauri; this file has its own.
const dom = new JSDOM("", { url: "http://localhost/" });
const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
beforeAll(() => {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: dom.window.localStorage });
});
beforeEach(() => localStorage.clear());
afterAll(() => {
  if (original) Object.defineProperty(globalThis, "localStorage", original);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

const KEY = "read-aware-page-contents";
const offer = (key: string, ...placements: PluginPagePlacement[]) => ({ key, placements });
const translation = offer("dictionary:translation", "below", "beside", "margin");
const words = offer("dictionary:words", "above", "margin", "below");
const notes = offer("notes:margin", "margin");
const contents = [translation, words, notes];
const shown = (book: string, offered = contents) => Object.fromEntries(pageContentPlacements(book, offered));

test("a content is on in the book it was chosen for, and elsewhere begins where it last stood", async () => {
  expect(shown("a")).toEqual({});
  expect(preferredPlacement(translation)).toBe("below");
  await choosePageContent("a", contents, translation.key, "beside");
  expect(shown("a")).toEqual({ [translation.key]: "beside" });
  expect(shown("b")).toEqual({});
  expect(preferredPlacement(translation)).toBe("beside");
  await choosePageContent("a", contents, translation.key, null);
  expect(shown("a")).toEqual({});
  expect(preferredPlacement(translation)).toBe("beside");
  // A book with nothing on it leaves nothing behind.
  expect(JSON.parse(localKV.getItem(KEY)!).books).toEqual({});
});

test("one content stands beside the text: the one there before goes under it, or off", async () => {
  await choosePageContent("a", contents, translation.key, "beside");
  await choosePageContent("a", contents, words.key, "above");
  expect(shown("a")).toEqual({ [translation.key]: "beside", [words.key]: "above" });
  await choosePageContent("a", contents, notes.key, "margin");
  expect(shown("a")).toEqual({ [translation.key]: "below", [words.key]: "above", [notes.key]: "margin" });
  await choosePageContent("a", contents, words.key, "margin");
  expect(shown("a")).toEqual({ [translation.key]: "below", [words.key]: "margin" });
});

test("a place its plugin no longer offers is not used, and is kept for when it does", async () => {
  await choosePageContent("a", contents, translation.key, "margin");
  const fewer = offer(translation.key, "below");
  expect(shown("a", [fewer])).toEqual({});
  expect(shown("a", [])).toEqual({});
  expect(preferredPlacement(fewer)).toBe("below");
  expect(shown("a")).toEqual({ [translation.key]: "margin" });
});

test("unreadable choices are none, and the next choice replaces them", async () => {
  for (const raw of ["{", "null", "[]", '{"books":3}', '{"books":{"a":{"dictionary:translation":"over"}}}']) {
    localKV.setItem(KEY, raw);
    expect(shown("a")).toEqual({});
  }
  await choosePageContent("a", contents, translation.key, "below");
  expect(shown("a")).toEqual({ [translation.key]: "below" });
});

test("whoever reads the choice hears of it", async () => {
  let heard = 0;
  const stop = pageContentChoiceStore.subscribe(() => heard++);
  await choosePageContent("a", contents, translation.key, "below");
  expect(heard).toBeGreaterThan(0);
  stop();
});
