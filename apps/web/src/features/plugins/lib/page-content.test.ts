import { describe, expect, test } from "bun:test";
import { normalizePageContent, normalizePageNote } from "./page-content";
import type { PluginPageContent } from "./plugin-types";

const content = (extra: object = {}) =>
  ({
    id: "translation",
    title: "Translation",
    placements: ["below"],
    provide: async () => ({}),
    ...extra,
  }) as PluginPageContent;

describe("a page content's registration", () => {
  test("is taken with what it declares and nothing else", () => {
    const placements = ["below", "beside"];
    const registered = normalizePageContent(content({ placements, icon: "translate", extra: 1 }));
    expect(registered).toMatchObject({ id: "translation", icon: "translate", placements: ["below", "beside"] });
    expect(registered).not.toHaveProperty("extra");
    expect(registered.placements).not.toBe(placements as never);
  });

  test.each([
    ["an id that is no id", { id: "Not An Id" }],
    ["no title", { title: "" }],
    ["no placement", { placements: [] }],
    ["an unknown placement", { placements: ["over"] }],
    ["the same placement twice", { placements: ["below", "below"] }],
    ["nothing to provide", { provide: undefined }],
    ["options that cannot be asked for", { options: {} }],
  ])("is refused with %s", (_, extra) => {
    expect(() => normalizePageContent(content(extra))).toThrow(
      expect.objectContaining({ code: "plugin/invalid-input" }),
    );
  });
});

describe("a page note", () => {
  test("of nothing is no note", () => {
    for (const value of [undefined, null, { kind: "text", text: " \n" }, { kind: "words", words: [] }])
      expect(normalizePageNote(value, 10)).toBeNull();
  });

  test("keeps its text and its language", () => {
    expect(normalizePageNote({ kind: "text", text: " 你好。\n再见。 ", language: " zh-Hans " }, 10)).toEqual({
      kind: "text",
      text: "你好。\n再见。",
      language: "zh-Hans",
    });
  });

  test("puts each word's note on one line and drops the empty ones", () => {
    const words = [
      { start: 0, end: 3, text: "a\n b" },
      { start: 4, end: 7, text: " " },
    ];
    expect(normalizePageNote({ kind: "words", words }, 10)).toEqual({
      kind: "words",
      words: [{ start: 0, end: 3, text: "a b" }],
    });
  });

  test.each([
    ["another kind", { kind: "html", html: "<b>" }],
    ["no text", { kind: "text" }],
    ["a runaway text", { kind: "text", text: "a".repeat(20_001) }],
    ["words that are no list", { kind: "words", words: {} }],
    ["a span past the passage", { kind: "words", words: [{ start: 8, end: 11, text: "a" }] }],
    ["an empty span", { kind: "words", words: [{ start: 2, end: 2, text: "a" }] }],
    [
      "spans that overlap",
      {
        kind: "words",
        words: [
          { start: 0, end: 4, text: "a" },
          { start: 3, end: 6, text: "b" },
        ],
      },
    ],
  ])("is refused with %s", (_, note) => {
    expect(() => normalizePageNote(note, 10)).toThrow(expect.objectContaining({ code: "plugin/invalid-input" }));
  });
});
