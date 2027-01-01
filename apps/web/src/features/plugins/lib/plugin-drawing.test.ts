import { describe, expect, test } from "bun:test";
import { decodePluginCallbacks } from "../runtime/plugin-callback-wire";
import type { PluginDrawing, PluginView } from "./plugin-types";
import { normalizePluginView, PluginViewError } from "./plugin-view";
import {
  isDrawingPage,
  pluginDrawingOwner,
  readDrawingMessage,
  registerPluginDrawingOwner,
  DRAWING_DATA_LIMIT,
} from "./plugin-drawing";

/** A view as it comes from the activation `signal` belongs to. */
const from = (signal: AbortSignal, data: object) =>
  normalizePluginView(decodePluginCallbacks({ data, callbacks: [] }, () => null, undefined, signal));
const page = (fields: object = {}) => ({ kind: "drawing", page: "pages/map.html", title: "Map", ...fields });

const around = (...blocks: object[]) => ({ kind: "blocks", blocks });
/** The drawing in a view made of `around(page())`. */
const drawn = (view: PluginView): PluginDrawing => {
  const block = view.kind === "blocks" ? view.blocks[0] : undefined;
  if (block?.kind !== "drawing") throw new Error("Expected a drawing");
  return block;
};

describe("a drawing", () => {
  test("names a page of the package by its plain path, and nothing else", () => {
    for (const path of ["map.html", "pages/map.html", "a/b-c/d_e.1.html"]) expect(isDrawingPage(path)).toBe(true);
    for (const path of [
      "",
      "map.js",
      "/map.html",
      "../map.html",
      "pages/../../other/map.html",
      "pages//map.html",
      ".hidden.html",
      "pages/.git/map.html",
      "https://example.com/map.html",
      "map.html?x=1",
      "map.html#a",
      "a\\map.html",
      "%2e%2e/map.html",
      `${"a".repeat(200)}.html`,
      null,
      7,
    ])
      expect([path, isDrawingPage(path)]).toEqual([path, false]);
  });

  test("is a block among the app’s own and never a view of its own", () => {
    expect(() => normalizePluginView(page())).toThrow("a block of a view");
    for (const view of [around(page()), { kind: "detail", title: "People", content: [page()] }])
      expect(JSON.stringify(normalizePluginView(view))).toContain('"kind":"drawing"');
  });

  test("stands on no settings page, however deep it lies", () => {
    const nested = [
      page(),
      { kind: "section", title: "People", blocks: [page()] },
      { kind: "group", blocks: [{ kind: "section", title: "People", blocks: [page()] }] },
      { kind: "columns", cells: [{ blocks: [{ kind: "text", text: "People" }] }, { blocks: [page()] }] },
      { kind: "row", cells: [{ block: { kind: "text", text: "People" } }, { block: page() }] },
    ];
    for (const block of nested) {
      for (const view of [around(block), { kind: "detail", content: [block] }]) {
        expect(() => normalizePluginView(view)).not.toThrow();
        expect(() => normalizePluginView(view, { drawings: false })).toThrow("settings page");
      }
    }
    const plain = around({ kind: "section", title: "People", blocks: [{ kind: "text", text: "None" }] });
    expect(() => normalizePluginView(plain, { drawings: false })).not.toThrow();
  });

  test("has its data copied and its height checked", () => {
    const data = { books: ["A"], none: undefined };
    const view = normalizePluginView(around(page({ data, height: 320 })));
    data.books.push("B");
    expect(drawn(view)).toMatchObject({ page: "pages/map.html", data: { books: ["A"] }, height: 320 });
    expect(drawn(normalizePluginView(around(page()))).height).toBe("content");

    const circle: Record<string, unknown> = {};
    circle.self = circle;
    for (const fields of [
      { title: " " },
      { title: undefined },
      { page: "../map.html" },
      { height: 39 },
      { height: 1201 },
      { height: Number.NaN },
      { height: "tall" },
      { onMessage: "run" },
      { data: circle },
      { data: 1n },
      { data: "x".repeat(DRAWING_DATA_LIMIT) },
    ])
      expect(() => normalizePluginView(around(page(fields)))).toThrow(PluginViewError);
  });

  test("belongs to the activation it came from, which must hold the permission", () => {
    const granted = new AbortController().signal;
    const refused = new AbortController().signal;
    const owner = { url: (path: string) => `raplugin://localhost/map/${path}`, allowed: true };
    registerPluginDrawingOwner(granted, owner);
    registerPluginDrawingOwner(refused, { ...owner, allowed: false });
    const view = from(granted, around(page()));
    expect(pluginDrawingOwner(drawn(view))).toBe(owner);
    // Normalized again on its way through the view session, it is still the plugin's.
    expect(pluginDrawingOwner(drawn(normalizePluginView(view)))).toBe(owner);
    expect(() => from(refused, around(page()))).toThrow("ui:drawings");
    // What a view says of itself makes it nobody's.
    const claimed = normalizePluginView(around(page({ pluginId: "map", owner })));
    expect(pluginDrawingOwner(drawn(claimed))).toBeUndefined();
  });
});

describe("what a page says", () => {
  const say = (fields: object) => readDrawingMessage({ readaware: 1, ...fields });

  test("is taken only in the page script’s own words", () => {
    expect(say({ type: "ready", extra: 1 })).toEqual({ type: "ready" });
    expect(say({ type: "size", height: 120.5 })).toEqual({ type: "size", height: 120.5 });
    expect(say({ type: "message", message: { open: "A" } })).toEqual({ type: "message", message: { open: "A" } });
    expect(say({ type: "control", name: "button", more: 1 })).toEqual({ type: "control", name: "button" });
    expect(say({ type: "link", url: "https://example.com/a" })).toEqual({
      type: "link",
      url: "https://example.com/a",
    });
    expect(say({ type: "key", key: { key: "Escape", code: "Escape", metaKey: "yes" } })).toEqual({
      type: "key",
      key: { key: "Escape", code: "Escape", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false },
    });
  });

  test("is left alone when it is anything else", () => {
    for (const input of [null, "ready", 1, {}, { type: "ready" }, { readaware: 2, type: "ready" }])
      expect(readDrawingMessage(input)).toBeNull();
    for (const fields of [
      {},
      { type: "close" },
      { type: "size" },
      { type: "size", height: "10" },
      { type: "size", height: Number.POSITIVE_INFINITY },
      { type: "message" },
      { type: "message", message: "x".repeat(DRAWING_DATA_LIMIT) },
      { type: "link", url: "javascript:alert(1)" },
      { type: "link", url: "file:///etc/passwd" },
      { type: "link", url: `https://example.com/${"a".repeat(2048)}` },
      { type: "control" },
      { type: "control", name: 1 },
      { type: "key" },
      { type: "key", key: null },
      { type: "key", key: { key: 1, code: "A" } },
      // Typing is the page's own, and so is a letter that is a shortcut in the app.
      { type: "key", key: { key: "c", code: "KeyC" } },
      { type: "key", key: { key: "]", code: "BracketRight", altKey: true } },
    ])
      expect(say(fields)).toBeNull();
  });
});
