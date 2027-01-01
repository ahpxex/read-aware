import { expect, test } from "bun:test";
import { normalizeScopeChange } from "./plugin-books-scope";

const refused = expect.objectContaining({ code: "plugin/invalid-input" });

test("a change of scope keeps what it says and nothing else", () => {
  expect(normalizeScopeChange({})).toEqual({});
  expect(
    normalizeScopeChange({
      filter: { author: ["Austen", "Austen"], "goals:mood": [], collection: ["c"] },
      group: "goals:mood",
      order: "progress",
      selected: ["a"],
    }),
  ).toEqual({
    filter: { author: ["Austen"], "goals:mood": [], collection: ["c"] },
    group: "goals:mood",
    order: "progress",
  });
});

test("groupings, orders and filters that do not exist are refused", () => {
  for (const change of [
    null,
    [],
    { group: "color" },
    { group: 3 },
    { order: "random" },
    { filter: [] },
    { filter: { color: ["red"] } },
    { filter: { author: "Austen" } },
    { filter: { author: [3] } },
    { filter: { "a:b:c": [] } },
    { filter: { author: Array.from({ length: 5_001 }, (_, index) => `${index}`) } },
    { filter: Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`p:${index}`, []])) },
  ])
    expect(() => normalizeScopeChange(change)).toThrow(refused);
});
