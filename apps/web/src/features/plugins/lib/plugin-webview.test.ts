import { describe, expect, test } from "bun:test";
import { decodePluginCallbacks } from "../runtime/plugin-callback-wire";
import { normalizePluginView, PluginViewError } from "./plugin-view";
import {
  isWebviewPage,
  pluginWebviewOwner,
  readWebviewMessage,
  registerPluginWebviewOwner,
  WEBVIEW_DATA_LIMIT,
} from "./plugin-webview";

/** A view as it comes from the activation `signal` belongs to. */
const from = (signal: AbortSignal, data: object) =>
  normalizePluginView(decodePluginCallbacks({ data, callbacks: [] }, () => null, undefined, signal));
const page = (fields: object = {}) => ({ kind: "webview", page: "pages/map.html", title: "Map", ...fields });

describe("a webview view", () => {
  test("names a page of the package by its plain path, and nothing else", () => {
    for (const path of ["map.html", "pages/map.html", "a/b-c/d_e.1.html"]) expect(isWebviewPage(path)).toBe(true);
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
      expect([path, isWebviewPage(path)]).toEqual([path, false]);
  });

  test("stands alone or as a block, with its data copied and its height checked", () => {
    const data = { books: ["A"], none: undefined };
    const view = normalizePluginView(page({ data, height: 320 }));
    data.books.push("B");
    expect(view).toMatchObject({ kind: "webview", page: "pages/map.html", data: { books: ["A"] }, height: 320 });
    const blocks = normalizePluginView({ kind: "blocks", blocks: [page()] });
    expect(blocks).toMatchObject({ blocks: [{ kind: "webview", height: "content" }] });

    const circle: Record<string, unknown> = {};
    circle.self = circle;
    for (const fields of [
      { title: " " },
      { title: undefined },
      { page: "../map.html" },
      { height: 39 },
      { height: 4001 },
      { height: Number.NaN },
      { height: "tall" },
      { onMessage: "run" },
      { data: circle },
      { data: 1n },
      { data: "x".repeat(WEBVIEW_DATA_LIMIT) },
    ])
      expect(() => normalizePluginView(page(fields))).toThrow(PluginViewError);
  });

  test("belongs to the activation it came from, which must hold the permission", () => {
    const granted = new AbortController().signal;
    const refused = new AbortController().signal;
    const owner = { url: (path: string) => `raplugin://localhost/map/${path}`, allowed: true };
    registerPluginWebviewOwner(granted, owner);
    registerPluginWebviewOwner(refused, { ...owner, allowed: false });
    const view = from(granted, page());
    if (view.kind !== "webview") throw new Error("Expected a webview");
    expect(pluginWebviewOwner(view)).toBe(owner);
    // Normalized again on its way through the view session, it is still the plugin's.
    expect(pluginWebviewOwner(normalizePluginView(view) as typeof view)).toBe(owner);
    expect(() => from(refused, page())).toThrow("ui:webviews");
    expect(() => from(refused, { kind: "blocks", blocks: [page()] })).toThrow("ui:webviews");
    // What a view says of itself makes it nobody's.
    const claimed = normalizePluginView(page({ pluginId: "map", owner }));
    expect(pluginWebviewOwner(claimed as typeof view)).toBeUndefined();
  });
});

describe("what a page says", () => {
  const say = (fields: object) => readWebviewMessage({ readaware: 1, ...fields });

  test("is taken only in the page script’s own words", () => {
    expect(say({ type: "ready", extra: 1 })).toEqual({ type: "ready" });
    expect(say({ type: "size", height: 120.5 })).toEqual({ type: "size", height: 120.5 });
    expect(say({ type: "message", message: { open: "A" } })).toEqual({ type: "message", message: { open: "A" } });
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
      expect(readWebviewMessage(input)).toBeNull();
    for (const fields of [
      {},
      { type: "close" },
      { type: "size" },
      { type: "size", height: "10" },
      { type: "size", height: Number.POSITIVE_INFINITY },
      { type: "message" },
      { type: "message", message: "x".repeat(WEBVIEW_DATA_LIMIT) },
      { type: "link", url: "javascript:alert(1)" },
      { type: "link", url: "file:///etc/passwd" },
      { type: "link", url: `https://example.com/${"a".repeat(2048)}` },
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
