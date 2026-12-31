import { beforeEach, expect, test } from "bun:test";
import { installFileGlobals, memoryStorage } from "@tests/helpers/file-globals";
import { getShelfView, saveShelfView, SHELF_VIEW_KEY, type ShelfView } from "./shelf-view";

const storage = new Map<string, string>();
installFileGlobals({ localStorage: memoryStorage(storage) });
beforeEach(() => storage.clear());

const FRESH: ShelfView = { layout: "grid", group: "none", sort: "recent" };
const CHOICES = {
  layout: ["grid", "list"],
  group: ["none", "status", "author", "format"],
  sort: ["recent", "added", "title", "author", "progress"],
} as const;

test("a new shelf is a flat grid, most recently read first", () => {
  for (const raw of [null, "", "{", "null", "{}", "[]"]) {
    storage.clear();
    if (raw !== null) storage.set(SHELF_VIEW_KEY, raw);
    expect(getShelfView()).toEqual(FRESH);
  }
});

test("every arrangement comes back as it was left", () => {
  for (const layout of CHOICES.layout)
    for (const group of CHOICES.group)
      for (const sort of CHOICES.sort) {
        saveShelfView({ layout, group, sort });
        expect(getShelfView()).toEqual({ layout, group, sort });
      }
});

test("a choice this build does not know reads as the default and leaves the others alone", () => {
  const kept: ShelfView = { layout: "list", group: "author", sort: "title" };
  for (const field of ["layout", "group", "sort"] as const)
    for (const junk of [null, 0, "", "covers", "constructor"]) {
      storage.set(SHELF_VIEW_KEY, JSON.stringify({ ...kept, [field]: junk }));
      expect(getShelfView()).toEqual({ ...kept, [field]: FRESH[field] });
    }
});

test("a plugin's grouping and what the reader chose to see under the books are kept", () => {
  const view: ShelfView = {
    layout: "grid",
    group: "taxonomy:language",
    sort: "title",
    labels: { "reading-time:book": true, "stars:line": false },
  };
  saveShelfView(view);
  expect(getShelfView()).toEqual(view);
  storage.set(SHELF_VIEW_KEY, JSON.stringify({ ...FRESH, labels: { a: "yes" }, group: ":language" }));
  expect(getShelfView()).toEqual(FRESH);
});
