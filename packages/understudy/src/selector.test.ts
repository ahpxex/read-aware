import { describe, expect, test } from "bun:test";
import { describeSelector, parseSelector } from "./selector";

describe("parseSelector", () => {
  test("bare text is CSS", () => {
    expect(parseSelector(".shelf > button")).toEqual([{ kind: "css", value: ".shelf > button" }]);
  });

  test("roles take quoted, loose and regex names and state options", () => {
    expect(parseSelector('role=button[name="Import"]')).toEqual([
      { kind: "role", value: "button", options: { name: "Import", exact: true } },
    ]);
    expect(parseSelector("role=button[name=imp][disabled]")).toEqual([
      { kind: "role", value: "button", options: { name: "imp", disabled: true } },
    ]);
    expect(parseSelector("role=heading[level=2][name=/^Chapter \\d+$/i]")).toEqual([
      { kind: "role", value: "heading", options: { level: 2, name: { source: "^Chapter \\d+$", flags: "i" } } },
    ]);
    expect(parseSelector("role=checkbox[checked=false]")).toEqual([
      { kind: "role", value: "checkbox", options: { checked: false } },
    ]);
  });

  test("text engines distinguish exact, loose and regex matching", () => {
    expect(parseSelector('text="Library"')).toEqual([{ kind: "text", value: "Library", exact: true }]);
    expect(parseSelector("text=library")).toEqual([{ kind: "text", value: "library", exact: false }]);
    expect(parseSelector("label=/e-?mail/i")).toEqual([
      { kind: "label", value: { source: "e-?mail", flags: "i" }, exact: false },
    ]);
  });

  test("chains split on >> outside quotes", () => {
    expect(parseSelector('css=book-view iframe >> frame >> text="a >> b" >> nth=-1')).toEqual([
      { kind: "css", value: "book-view iframe" },
      { kind: "frame" },
      { kind: "text", value: "a >> b", exact: true },
      { kind: "nth", index: -1 },
    ]);
  });

  test("filters, refs and test ids", () => {
    expect(parseSelector("li >> has-text=Chapter >> visible=true >> ref=e4 >> testid=shelf")).toEqual([
      { kind: "css", value: "li" },
      { kind: "filter", filter: { hasText: "Chapter" } },
      { kind: "filter", filter: { visible: true } },
      { kind: "ref", value: "e4" },
      { kind: "testid", value: "shelf" },
    ]);
  });

  test("rejects malformed selectors", () => {
    expect(() => parseSelector("")).toThrow("Empty selector");
    expect(() => parseSelector('text="open')).toThrow("Unterminated quote");
    expect(() => parseSelector("nth=first")).toThrow("nth needs an integer");
    expect(() => parseSelector("role=button[colour=red]")).toThrow("Unknown role option");
    expect(() => parseSelector("visible=yes")).toThrow("visible needs true or false");
  });

  test("describes selectors in the same syntax", () => {
    const text = 'role=button[name="Import"] >> nth=0';
    expect(describeSelector(parseSelector(text))).toBe(text);
    expect(describeSelector(parseSelector("role=heading[name=/^A/][level=1]"))).toBe(
      "role=heading[name=/^A/][level=1]",
    );
  });
});
