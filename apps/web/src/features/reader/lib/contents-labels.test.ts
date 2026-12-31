import { expect, test } from "bun:test";
import { joinContentsLabels, pluginContentsEntries } from "./contents-labels";
import type { TocEntry } from "./reader-types";

const toc = (...entries: Array<[depth: number, fraction?: number]>): TocEntry[] =>
  entries.map(([depth, fraction], index) => ({
    id: `${index}`,
    href: `${index}.xhtml`,
    label: `Entry ${index}`,
    depth,
    spineIndex: index,
    ...(fraction === undefined ? {} : { fraction }),
  }));
const spans = (entries: TocEntry[]) => pluginContentsEntries(entries).map(({ start, end }) => [start, end]);

test("an entry runs to the next at its depth or further out, with everything under it", () => {
  // Part one [1.1, 1.2], Part two [2.1 [2.1.1]], Afterword
  expect(spans(toc([0, 0], [1, 0.1], [1, 0.3], [0, 0.5], [1, 0.6], [2, 0.7], [0, 0.9]))).toEqual([
    [0, 0.5],
    [0.1, 0.3],
    [0.3, 0.5],
    [0.5, 0.9],
    [0.6, 0.9],
    [0.7, 0.9],
    [0.9, 1],
  ]);
});

test("a chapter and what it opens with start together and each has its own end", () => {
  expect(spans(toc([0, 0.2], [1, 0.2], [1, 0.3], [0, 0.4]))).toEqual([
    [0.2, 0.4],
    [0.2, 0.3],
    [0.3, 0.4],
    [0.4, 1],
  ]);
});

test("the sections of a chapter that is one file have no span: the chapter's is not theirs", () => {
  expect(spans(toc([0, 0.2], [1, 0.2], [1, 0.2], [2, 0.2], [1, 0.2], [0, 0.4]))).toEqual([
    [0.2, 0.4],
    [undefined, undefined],
    [undefined, undefined],
    [undefined, undefined],
    [undefined, undefined],
    [0.4, 1],
  ]);
});

test("an entry without a known place, or at the book's very end, has no span", () => {
  expect(spans(toc([0, 0], [0], [0, 1]))).toEqual([
    [0, 1],
    [undefined, undefined],
    [undefined, undefined],
  ]);
});

test("the words of several plugins stand side by side", () => {
  expect([...joinContentsLabels([{ a: "12 min", b: "3 min" }, { b: "2 notes" }])]).toEqual([
    ["a", "12 min"],
    ["b", "3 min · 2 notes"],
  ]);
});
