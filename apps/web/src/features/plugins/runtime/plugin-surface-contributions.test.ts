/** What a plugin adds to the app's own places, through the context it registers with. */
import { expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import type { PluginBookAccess, PluginDisposable, PluginPermission } from "../lib/plugin-types";
import {
  bookLabelsAtom,
  readerStatusAtom,
  searchSourcesAtom,
  blocksAtom,
  selectionActionsAtom,
  shelfFacetsAtom,
} from "../state/contributions";
import { buildPluginContext } from "./plugin-context";

function fixture(permissions: PluginPermission[] = [], bookAccess?: PluginBookAccess) {
  const disposables: PluginDisposable[] = [];
  const { context, lifecycle } = buildPluginContext(
    {
      id: "places",
      name: "Places",
      version: "1.0.0",
      schemaVersion: 1,
      permissions,
      requires: {},
      blocks: [{ id: "s", title: "S", places: ["book:below", "shelf.wall:start"] }],
    },
    "1.0.0",
    disposables,
    bookAccess,
  );
  lifecycle.promote();
  return {
    context,
    close: () => {
      for (const item of disposables.reverse()) item.dispose();
    },
  };
}

const one = { mode: "book", bookId: "mine" } as const;
const place = { fraction: 0.5, page: 5, pages: 10, chapter: null };

test("words on the reader's page are for a plugin that may put something there", async () => {
  const without = fixture();
  expect(without.context.contributions.readerStatus).toBeUndefined();
  expect(without.context.contributions.contentsLabels).toBeUndefined();
  without.close();

  const { context, close } = fixture(["reader:page"], one);
  try {
    context.contributions.readerStatus!.register({
      id: "left",
      title: "Left",
      provide: ({ place }) => ` page ${place.page}\n`,
    });
    const [item] = getDefaultStore().get(readerStatusAtom);
    expect(item).toMatchObject({ key: "places:left", pluginId: "places" });
    expect(await item!.provide({ book: { id: "mine", title: "Mine" }, place })).toBe("page 5");
    await expect(
      Promise.resolve(item!.provide({ book: { id: "other", title: "Other" }, place })),
    ).rejects.toMatchObject({
      code: "plugin/object-access-denied",
    });
  } finally {
    close();
  }
  expect(getDefaultStore().get(readerStatusAtom)).toEqual([]);
});

test("a plugin given one book is asked about that one only", async () => {
  const { context, close } = fixture([], one);
  const asked: string[][] = [];
  try {
    context.contributions.bookLabels.register({
      id: "labels",
      title: "Labels",
      provide: ({ bookIds }) => {
        asked.push(bookIds);
        return { mine: "read twice", other: "a guess" };
      },
    });
    context.contributions.shelfFacets.register({
      id: "facet",
      title: "Facet",
      provide: ({ bookIds }) => {
        asked.push(bookIds);
        return { groups: [{ id: "g", label: "G" }], books: { mine: ["g"], other: ["g"] } };
      },
    });
    const store = getDefaultStore();
    const labels = store.get(bookLabelsAtom)[0]!;
    expect(await labels.provide({ bookIds: ["other", "mine"] })).toEqual({ mine: "read twice" });
    expect(await labels.provide({ bookIds: ["other"] })).toEqual({});
    expect(await store.get(shelfFacetsAtom)[0]!.provide({ bookIds: ["other", "mine"] })).toEqual({
      groups: [{ id: "g", label: "G" }],
      books: { mine: ["g"] },
    });
    expect(asked).toEqual([["mine"], ["mine"]]);
  } finally {
    close();
  }
});

test("a block hears nothing of a book that is not the plugin's, and is not on its page", async () => {
  const { context, close } = fixture([], one);
  try {
    const asked: unknown[] = [];
    context.contributions.blocks.register({
      id: "s",
      view: ({ book }) => (asked.push(book!.id), { kind: "markdown", markdown: "Yours" }),
    });
    const block = getDefaultStore().get(blocksAtom)[0]!;
    expect(await block.view({ place: "book:below", book: { id: "mine" } })).toMatchObject({
      markdown: "Yours",
    });
    expect(await block.view({ place: "book:below", book: { id: "other" } })).toBeNull();
    expect(asked).toEqual(["mine"]);
  } finally {
    close();
  }
});

test("a block hears of the page it stands on only what is the plugin's to know", async () => {
  const input = {
    place: "shelf.wall:start" as const,
    books: ["other", "mine"],
    scope: {
      filter: { author: ["Ursula"], status: ["reading"], "places:mood": ["calm"], "others:shelf": ["a"] },
      group: "none",
      order: "recent" as const,
      selected: ["other", "mine"],
    },
  };
  const heard = async (permissions: PluginPermission[], access?: PluginBookAccess) => {
    const { context, close } = fixture(permissions, access);
    try {
      let told: unknown;
      context.contributions.blocks.register({ id: "s", view: (asked) => ((told = asked), null) });
      await getDefaultStore().get(blocksAtom)[0]!.view(input);
      return told;
    } finally {
      close();
    }
  };
  expect(await heard(["library:read"])).toEqual(input);
  expect(await heard([], one)).toEqual({
    ...input,
    books: ["mine"],
    scope: { ...input.scope, filter: { status: ["reading"], "places:mood": ["calm"] }, selected: ["mine"] },
  });
});

test("an action that speaks of selected words by itself hears none of a book that is not the plugin's", async () => {
  const { context, close } = fixture(["reading:read"], one);
  try {
    const heard: string[] = [];
    context.contributions.selectionActions.register({
      id: "say",
      title: "Say",
      run: () => {},
      glance: ({ text }) => (heard.push(text), { kind: "markdown", markdown: text }),
    });
    const [action] = getDefaultStore().get(selectionActionsAtom);
    const words = (bookId: string) => ({
      text: `of ${bookId}`,
      cfiRange: null,
      chapterHref: null,
      book: { id: bookId, title: bookId },
      source: "selection" as const,
    });
    expect(await action!.glance!(words("mine"))).toMatchObject({ markdown: "of mine" });
    expect(await action!.glance!(words("other"))).toBeNull();
    expect(heard).toEqual(["of mine"]);
  } finally {
    close();
  }
});

test("only a plugin that may read along hears what is selected before it is chosen", () => {
  const { context, close } = fixture([], one);
  try {
    const action = { id: "say", title: "Say", run: () => {} };
    expect(() => context.contributions.selectionActions.register({ ...action, glance: () => null })).toThrow(
      "requires reading:read",
    );
    expect(getDefaultStore().get(selectionActionsAtom)).toEqual([]);
    context.contributions.selectionActions.register(action);
    expect(getDefaultStore().get(selectionActionsAtom)).toHaveLength(1);
  } finally {
    close();
  }
});

test("a search source answers with so many lines of plain text, and needs to be let into the library", async () => {
  const without = fixture([], one);
  expect(without.context.contributions.searchSources).toBeUndefined();
  without.close();

  const { context, close } = fixture(["library:read"], one);
  try {
    let answer: unknown = [
      { id: "a", title: "  two\n lines ", detail: "", icon: "book" },
      { id: "b", title: "b" },
      { id: "c", title: "c" },
    ];
    context.contributions.searchSources!.register({
      id: "words",
      title: "Words",
      search: () => answer as never,
      open: () => {},
    });
    const [source] = getDefaultStore().get(searchSourcesAtom);
    expect(await source!.search({ query: "x", limit: 2 })).toEqual([
      { id: "a", title: "two lines", icon: "book" },
      { id: "b", title: "b" },
    ]);
    answer = [
      { id: "a", title: "a" },
      { id: "a", title: "again" },
    ];
    await expect(Promise.resolve().then(() => source!.search({ query: "x", limit: 2 }))).rejects.toMatchObject({
      code: "plugin/invalid-input",
    });
  } finally {
    close();
  }
});
