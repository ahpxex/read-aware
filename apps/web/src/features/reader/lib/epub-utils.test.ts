import { describe, expect, test } from "bun:test";
import { adjacentTocEntry, findTocIndexForHref, flattenTocOnce, hrefMatches } from "./epub-utils";
import type { TocEntry } from "./reader-types";

const entry = (href: string, index: number): TocEntry => ({
  id: `e${index}`,
  href,
  label: `Entry ${index}`,
  depth: 0,
  spineIndex: index,
});
const toc = (...hrefs: string[]) => hrefs.map(entry);

describe("findTocIndexForHref", () => {
  test("a fragment picks its own chapter among those sharing a file", () => {
    const entries = toc("text/a.xhtml", "text/a.xhtml#two", "text/b.xhtml");
    expect(findTocIndexForHref(entries, "text/a.xhtml#two")).toBe(1);
    expect(findTocIndexForHref(entries, "text/a.xhtml")).toBe(0);
  });

  test("an unknown fragment falls back to its file's first entry", () => {
    expect(findTocIndexForHref(toc("text/a.xhtml", "text/b.xhtml#x"), "text/b.xhtml#missing")).toBe(1);
  });

  test("paths match at segment boundaries in either direction", () => {
    const entries = toc("OEBPS/text/a.xhtml", "b.xhtml");
    expect(findTocIndexForHref(entries, "text/a.xhtml")).toBe(0);
    expect(findTocIndexForHref(entries, "../OEBPS/text/b.xhtml")).toBe(1);
    expect(findTocIndexForHref(entries, "/OEBPS/text/a.xhtml")).toBe(0);
  });

  test("a file name is not matched by another that merely ends with its characters", () => {
    const entries = toc("text/11.xhtml", "text/1.xhtml");
    expect(findTocIndexForHref(entries, "text/1.xhtml")).toBe(1);
    expect(hrefMatches("text/11.xhtml", "1.xhtml")).toBe(false);
    expect(hrefMatches("text/1.xhtml", "1.xhtml")).toBe(true);
  });

  test("no href and unknown hrefs find nothing", () => {
    expect(findTocIndexForHref(toc("a.xhtml"), null)).toBe(-1);
    expect(findTocIndexForHref(toc("a.xhtml"), "z.xhtml")).toBe(-1);
  });

  test("a TOC of tens of thousands of entries answers by lookup", () => {
    const entries = toc(...Array.from({ length: 50_000 }, (_, index) => `text/c${index}.xhtml#p${index % 3}`));
    const started = performance.now();
    for (let index = 0; index < 50_000; index += 7)
      expect(findTocIndexForHref(entries, entries[index]!.href)).toBe(index);
    // Generous: an index answers these in milliseconds; a scan per lookup would take seconds.
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe("adjacentTocEntry", () => {
  test("steps past entries that share the current target", () => {
    const entries = toc("a.xhtml", "a.xhtml", "b.xhtml");
    expect(adjacentTocEntry(entries, "a.xhtml", 1)?.href).toBe("b.xhtml");
    expect(adjacentTocEntry(entries, "b.xhtml", -1)?.href).toBe("a.xhtml");
  });
});

describe("flattenTocOnce", () => {
  test("flattens a source TOC once", () => {
    const items = [{ label: "One", href: "a.xhtml", subitems: [{ label: "Two", href: "a.xhtml#2" }] }];
    const first = flattenTocOnce(items);
    expect(first.map((item) => [item.href, item.depth])).toEqual([
      ["a.xhtml", 0],
      ["a.xhtml#2", 1],
    ]);
    expect(flattenTocOnce(items)).toBe(first);
  });
});
