import { expect, test } from "bun:test";
import { luaArray, parseLuaTable } from "./lua-table";
import { looksLikeKoreaderSidecar, parseKoreaderSidecar } from "./koreader-sidecar";

const bytes = (text: string) => new TextEncoder().encode(text);

// As KOReader's dump.lua writes it: `%q` strings, a backslash before a real
// newline, control and other bytes as \ddd.
const CURRENT = `-- we can read Lua syntax here!
return {
    ["annotations"] = {
        [1] = {
            ["chapter"] = "Chapter 1",
            ["color"] = "red",
            ["datetime"] = "2024-01-05 21:14:03",
            ["drawer"] = "lighten",
            ["note"] = "My \\"note\\"\\9tab \\226\\128\\148 dash",
            ["page"] = "/body/DocFragment[3]/body/p[2]/text().0",
            ["pageno"] = 12,
            ["pos0"] = "/body/DocFragment[3]/body/p[2]/text().0",
            ["pos1"] = "/body/DocFragment[3]/body/p[2]/text().25",
            ["text"] = "A beginning is the time\\
for taking",
        },
        [2] = {
            ["datetime"] = "2024-01-05 21:20:00",
            ["page"] = "/body/DocFragment[5]/body/p[1]/text().0",
            ["text"] = "in Chapter 2",
        },
        [3] = {
            ["color"] = "blue",
            ["datetime"] = "2024-01-06 08:00:00",
            ["drawer"] = "underscore",
            ["page"] = "/body/DocFragment[7]/body/p[9]/text().4",
            ["pageno"] = 30,
            ["text"] = "Underlined",
        },
    },
    ["doc_path"] = "/mnt/onboard/Books/Dune.epub",
    ["doc_props"] = {
        ["authors"] = "Frank Herbert\\
Brian Herbert",
        ["title"] = "Dune",
    },
    ["percent_finished"] = 0.5,
    ["summary"] = {
        ["status"] = "reading",
    },
}
`;

test("current sidecars: highlights, notes, styles and places; page bookmarks are counted, not imported", () => {
  const source = parseKoreaderSidecar(bytes(CURRENT));
  expect(source.skipped).toEqual({ bookmarks: 1, placeholders: 0, unrecognized: 0 });
  expect(source.books).toEqual([
    {
      title: "Dune",
      authors: ["Frank Herbert", "Brian Herbert"],
      annotations: [
        {
          kind: "note",
          quote: "A beginning is the time\nfor taking",
          body: 'My "note"\ttab — dash',
          createdAt: new Date(2024, 0, 5, 21, 14, 3).toISOString(),
          position: 12,
          section: { index: 2 },
        },
        {
          kind: "highlight",
          quote: "Underlined",
          createdAt: new Date(2024, 0, 6, 8, 0, 0).toISOString(),
          color: "blue",
          style: "underline",
          position: 30,
          section: { index: 6 },
        },
      ],
    },
  ]);
  expect(looksLikeKoreaderSidecar(CURRENT)).toBe(true);
});

test("older sidecars pair per-page highlights with the bookmarks holding their notes", () => {
  const source = parseKoreaderSidecar(
    bytes(`return {
  ["bookmarks"] = {
    [1] = { ["datetime"] = "2020-02-02 10:00:00", ["highlighted"] = true, ["notes"] = "Passage one",
            ["page"] = "/body/DocFragment[2]/body/p[1]/text().0", ["text"] = "Own note" },
    [2] = { ["datetime"] = "2020-02-02 11:00:00", ["highlighted"] = true, ["notes"] = "Passage two",
            ["page"] = "/body/DocFragment[4]/body/p[1]/text().0", ["text"] = "Page 9 Passage two @ 2020-02-02 11:00:00" },
    [3] = { ["datetime"] = "2020-02-02 12:00:00", ["page"] = 14, ["text"] = "Page 14 @ 2020-02-02 12:00:00" },
  },
  ["highlight"] = {
    [9] = {
      [1] = { ["datetime"] = "2020-02-02 11:00:00", ["drawer"] = "lighten", ["pos0"] = "/body/DocFragment[4]/body/p[1]/text().0", ["text"] = "Passage two" },
    },
    [3] = {
      [1] = { ["datetime"] = "2020-02-02 10:00:00", ["drawer"] = "lighten", ["pos0"] = "/body/DocFragment[2]/body/p[1]/text().0", ["text"] = "Passage one" },
    },
  },
  ["stats"] = { ["title"] = "Old Book", ["authors"] = "Someone" },
}`),
  );
  expect(source.skipped.bookmarks).toBe(1);
  expect(source.books[0].title).toBe("Old Book");
  expect(source.books[0].annotations).toEqual([
    {
      kind: "note",
      quote: "Passage one",
      body: "Own note",
      createdAt: new Date(2020, 1, 2, 10).toISOString(),
      position: 3,
      section: { index: 1 },
    },
    // The automatic "Page 9 … @ time" text is not a note the user wrote.
    {
      kind: "highlight",
      quote: "Passage two",
      createdAt: new Date(2020, 1, 2, 11).toISOString(),
      position: 9,
      section: { index: 3 },
    },
  ]);
});

test("a sidecar without properties takes the book file's name", () => {
  const source = parseKoreaderSidecar(
    bytes(
      `return { ["doc_path"] = "/sdcard/Books/The Trial.pdf", ["annotations"] = { { ["drawer"] = "lighten", ["page"] = 4, ["text"] = "Someone must have" } } }`,
    ),
  );
  expect(source.books[0]).toMatchObject({
    title: "The Trial",
    authors: [],
    annotations: [{ kind: "highlight", quote: "Someone must have", section: { index: 3 } }],
  });
});

test("anything but a table literal is refused, never evaluated", () => {
  for (const text of [
    "return os.execute('rm -rf /')",
    'return { ["a"] = 1 + 1 }',
    "return { a = b }",
    'return { "unterminated }',
    "return {} extra",
    "x = {}",
  ])
    expect(() => parseKoreaderSidecar(bytes(text))).toThrow(
      expect.objectContaining({ code: "annotations/import-unrecognized" }),
    );
  // A table nested past any real sidecar's depth.
  expect(() => parseLuaTable(bytes(`return ${"{".repeat(100)}${"}".repeat(100)}`))).toThrow();
});

test("Lua literals: long strings, escapes, numbers, separators and nil holes", () => {
  const table = parseLuaTable(
    bytes(`--[==[ block
comment ]==]
return { [[
long]], [=[a]]b]=], 'single\\'s', "\\x41\\u{4E2D}\\z
      end", 0x10, -1.5e2, true; nil, n = inf, k = false, }`),
  );
  expect(luaArray(table)).toEqual(["long", "a]]b", "single's", "A中end", 16, -150, true]);
  expect(table.get("k")).toBe(false);
  expect(table.has("n")).toBe(false);
  expect(table.has(8)).toBe(false);
});
