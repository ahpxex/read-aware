import { expect, test } from "bun:test";
import type {
  PluginBlock,
  PluginDetailView,
  PluginDocument,
  PluginListView,
  PluginView,
} from "@read-aware/plugin-types";
import { bookWordsView, standsIn, wordsOnPage } from "../src/book-words";
import type { DictionaryPluginContext, SavedWord } from "../src/types";
import { createLiveView } from "../../../apps/web/src/features/plugins/runtime/plugin-live-view";

const book = { id: "book-1", title: "Refactoring" };
const range = (bookId: string) => ({ bookId, contentVersion: "v1", cfi: "epubcfi(/6/4!/4/2)" });

function word(term: string, data: Partial<SavedWord> = {}, bookId = book.id): PluginDocument<SavedWord> {
  return {
    id: `English ${term.toLowerCase()}`,
    revision: term,
    updatedAt: "2026-12-31T00:00:00.000Z",
    bookId,
    data: {
      term,
      language: "English",
      entry: { headword: term, gist: `What ${term} means`, senses: [] },
      addedAt: "2026-12-31T00:00:00.000Z",
      ...data,
    },
  };
}

test("a word stands on the page only as a word of its own, in scripts that part their words", () => {
  expect(standsIn("the dilemma is here", "dilemma")).toBe(true);
  expect(standsIn("dilemmas are here", "dilemma")).toBe(false);
  expect(standsIn("an undilemma, a dilemma.", "dilemma")).toBe(true);
  expect(standsIn("no such word", "")).toBe(false);
  expect(standsIn("他陷入了两难境地之中", "两难")).toBe(true);
  expect(standsIn("ils l’ont dit", "ont")).toBe(true);
});

test("words come in the page's order, found as they were read or as the dictionary lists them, across line breaks", () => {
  const words = [
    word("smell"),
    word("hard\nchoice"),
    word("stinks", { entry: { headword: "stink", senses: [] } }),
    word("Dilemma"),
  ];
  const found = wordsOnPage(words, "If it stink, change it.\nNow comes the DILEMMA: a hard choice.");
  expect(found.map(({ data }) => data.term)).toEqual(["stinks", "Dilemma", "hard\nchoice"]);
  expect(wordsOnPage(words, "")).toEqual([]);
});

function fixture(saved: PluginDocument<SavedWord>[], layout: "docked" | "exclusive" = "docked") {
  const state = { page: "Now comes the dilemma.", went: [] as unknown[], disposed: 0 };
  const published: { revision: number; view: PluginView }[] = [];
  let changed!: (change: unknown) => Promise<void>;
  let moved!: (session: unknown) => Promise<void>;
  const session = () => ({ bookId: book.id, status: "ready", visibleText: state.page });
  const ctx = {
    locale: "en",
    services: {
      storage: {
        get: () => null,
        collection: () => ({
          list: async () => [...saved],
          delete: async (id: string) =>
            void saved.splice(
              saved.findIndex((doc) => doc.id === id),
              1,
            ),
        }),
        observeDocuments(_query: unknown, handler: typeof changed) {
          changed = handler;
          return { dispose: () => state.disposed++ };
        },
      },
      ui: {
        publishView: async (_channel: unknown, update: { revision: number; view: PluginView }) => {
          published.push(update);
          return { status: "applied" };
        },
        reader: { snapshot: async () => ({ layout }) },
      },
    },
    domains: {
      reading: {
        queries: { session: async () => session() },
        commands: { goTo: async (target: unknown) => void state.went.push(target) },
        events: {
          observeSession(handler: typeof moved) {
            moved = handler;
            return { dispose: () => state.disposed++ };
          },
        },
      },
    },
  } as unknown as DictionaryPluginContext;
  ctx.services.ui.liveView = createLiveView(() => ctx.services.ui.publishView);
  return {
    ctx,
    state,
    published,
    latest: () => published[published.length - 1]!,
    change: () => changed({ sequence: 1, status: "ready" }),
    turnTo: (page: string) => {
      state.page = page;
      return moved(session());
    },
    moved: (value: unknown) => moved(value),
  };
}

/** What the panel shows: each part's title with its words. */
function parts(view: PluginView): [string | undefined, string[]][] {
  if (view.kind === "list") return [[view.emptyText, view.items.map(({ title }) => title)]];
  if (view.kind !== "blocks") throw new Error(`Unexpected ${view.kind} view`);
  return view.blocks.map((block) => {
    const section = block as Extract<PluginBlock, { kind: "section" }>;
    return [section.title, (section.blocks[0] as PluginListView).items.map(({ title }) => title)];
  });
}

async function open(view: PluginView, term: string): Promise<PluginDetailView> {
  if (view.kind !== "blocks") throw new Error("No words");
  const items = view.blocks.flatMap(
    (block) => ((block as { blocks: PluginListView[] }).blocks[0] as PluginListView).items,
  );
  const result = await items.find(({ title }) => title === term)!.onSelect!();
  return (result as { view: PluginDetailView }).view;
}

test("the panel puts the words of the page first, and follows the page and the list", async () => {
  const saved = [word("dilemma", {}, "another-book"), word("stink"), word("elsewhere", {}, "another-book")];
  const f = fixture(saved);
  const view = await bookWordsView(f.ctx, book);
  expect(parts(view)).toEqual([
    ["On this page", ["dilemma"]],
    ["Elsewhere in this book", ["stink"]],
  ]);

  const subscription = await view.live!.subscribe({} as never);
  await f.change();
  await f.turnTo("If it is a stink, change it.");
  expect(parts(f.latest().view)).toEqual([["On this page", ["stink"]]]);

  // Pages without other words, and other books, change nothing.
  const before = f.published.length;
  await f.turnTo("A stink again.");
  await f.moved({ bookId: "another-book", status: "ready", visibleText: "dilemma" });
  expect(f.published).toHaveLength(before);

  await f.turnTo("Nothing here.");
  expect(parts(f.latest().view)).toEqual([["In this book", ["stink"]]]);
  saved.unshift(word("hierarchy"));
  await f.change();
  expect(parts(f.latest().view)).toEqual([["In this book", ["hierarchy", "stink"]]]);
  expect(f.published.map(({ revision }) => revision)).toEqual(f.published.map((_, index) => index + 1));

  subscription.dispose();
  expect(f.state.disposed).toBe(2);
});

test("an empty panel says how words get there", async () => {
  const f = fixture([word("elsewhere", {}, "another-book")]);
  expect(parts(await bookWordsView(f.ctx, book))).toEqual([
    ["Words you look up in this book appear here. Select a word and choose “Look up”.", []],
  ]);
});

test("a word read in this book leads back to its place; a deleted one leads back to the panel", async () => {
  const saved = [word("dilemma", { range: range(book.id) }), word("stink"), word("other", { range: range("else") })];
  const f = fixture(saved);
  const view = await bookWordsView(f.ctx, book);
  const entry = await open(view, "dilemma");
  expect(entry.actions!.map(({ label }) => label)).toEqual(["Show in book", "Delete word"]);
  expect(await entry.actions![0]!.run()).toBeUndefined();
  expect(f.state.went).toEqual([range(book.id)]);
  expect((await open(view, "stink")).actions!.map(({ id }) => id)).toEqual(["remove"]);
  expect((await open(view, "other")).actions!.map(({ id }) => id)).toEqual(["remove"]);

  const removed = (await entry.actions![1]!.run()) as { view: PluginView; navigation: string; toast: string };
  expect(removed.navigation).toBe("reset");
  expect(removed.toast).toContain("dilemma");
  expect(parts(removed.view)).toEqual([["In this book", ["stink", "other"]]]);
});

test("on a phone, going to the place puts the sheet away", async () => {
  const f = fixture([word("dilemma", { range: range(book.id) })], "exclusive");
  const entry = await open(await bookWordsView(f.ctx, book), "dilemma");
  expect(await entry.actions![0]!.run()).toEqual({ close: true });
});
