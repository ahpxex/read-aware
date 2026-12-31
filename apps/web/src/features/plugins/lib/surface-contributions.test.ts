import { describe, expect, test } from "bun:test";
import { normalizeLabel, normalizeLabels, normalizeSection, normalizeShelfGroups } from "./surface-contributions";

const refused = expect.objectContaining({ code: "plugin/invalid-input" });

describe("a label", () => {
  test("is one line of words, or nothing", () => {
    expect(normalizeLabel("  12 min\n left ")).toBe("12 min left");
    for (const nothing of [null, undefined, "", " \n"]) expect(normalizeLabel(nothing)).toBeNull();
  });
  test("is refused when it is no text, or more than a line holds", () => {
    for (const value of [3, {}, "x".repeat(121)]) expect(() => normalizeLabel(value)).toThrow(refused);
  });
  test("is taken only for what was asked about", () => {
    expect(normalizeLabels({ a: "1", b: " ", c: "3", constructor: "4" }, ["a", "b", "d", "toString"])).toEqual({
      a: "1",
    });
    for (const answer of [null, "a", ["a"]]) expect(() => normalizeLabels(answer, ["a"])).toThrow(refused);
  });
});

describe("a facet's groups", () => {
  const groups = [
    { id: "f", label: "Fiction" },
    { id: "h", label: " History " },
  ];
  test("keep their order, and hold the books that were asked about", () => {
    expect(normalizeShelfGroups({ groups, books: { a: ["h", "f", "h"], b: [], c: ["f"] } }, ["a", "b"])).toEqual({
      groups: [
        { id: "f", label: "Fiction" },
        { id: "h", label: "History" },
      ],
      books: { a: ["h", "f"] },
    });
  });
  test.each([
    ["no groups", { books: {} }],
    ["no books", { groups }],
    ["a group without a name", { groups: [{ id: "f", label: "" }], books: {} }],
    ["the same group twice", { groups: [groups[0], groups[0]], books: {} }],
    ["a book in a group it does not list", { groups, books: { a: ["x"] } }],
  ])("are refused with %s", (_, answer) => {
    expect(() => normalizeShelfGroups(answer, ["a"])).toThrow(refused);
  });
});

test("a section names the places it can stand in, each once", () => {
  const section = (places: unknown) => normalizeSection({ id: "s", title: "S", places, view: () => null } as never);
  expect(section(["agent", "stats"]).places).toEqual(["agent", "stats"]);
  for (const places of [undefined, [], ["somewhere"], ["agent", "agent"]])
    expect(() => section(places)).toThrow(refused);
});
