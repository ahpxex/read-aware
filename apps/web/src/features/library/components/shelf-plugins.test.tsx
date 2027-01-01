/**
 * Plugins' blocks on the library page and in its place: what each is told, how
 * it changes what the page looks at, and a page of a plugin made of the same
 * parts. The plugin side is what a plugin registers; the library is a fixed one.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import { getDefaultStore } from "jotai";
import type { PluginBlockInput, PluginBooksScopeChange, PluginView } from "@read-aware/plugin-types";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { NamedPluginBlock } from "@/features/plugins/components/NamedPluginBlock";
import { PluginPageHost } from "@/features/plugins/components/PluginPageHost";
import { AppPartsContext } from "@/features/plugins/lib/app-parts";
import type { RegisteredBlock } from "@/features/plugins/lib/plugin-types";
import { shelfInsteadAtom } from "@/features/plugins/state/block-places";
import { registerBlockContribution } from "@/features/plugins/state/contributions";
import { pluginsReadyAtom } from "@/features/plugins/state/installed-plugins";
import { ShelfViewMenu } from "@/features/shelf/components/ShelfViewMenu";
import { DEFAULT_SHELF_VIEW } from "@/features/shelf/lib/shelf-view";
import { shelfPagesAtom, shelfScope } from "@/features/shelf/state/shelf-scope";
import { PageContext, pluginPage } from "@/state/page";
import { activeCollectionAtom, shelfSelectionAtom, shelfViewAtom, type TopNav } from "@/state/ui";
import type { LibraryBook } from "../lib/library-types";
import { shelfParts } from "../shelf-parts";
import { ShelfSourceContext, type ShelfSource } from "../state/shelf-source";
import { LibraryWorkspace } from "./LibraryWorkspace";

const book = (id: string, title: string, author: string, patch: Partial<LibraryBook> = {}): LibraryBook =>
  ({
    id,
    title,
    author,
    format: "epub",
    readingStatus: "unread",
    collectionId: null,
    tags: [],
    progress: 0,
    createdAt: "2026-01-01T00:00:00Z",
    ...patch,
  }) as unknown as LibraryBook;

const BOOKS = [
  book("emma", "Emma", "Jane Austen", { collectionId: "novels" } as Partial<LibraryBook>),
  book("persuasion", "Persuasion", "Jane Austen"),
  book("walden", "Walden", "Henry David Thoreau", { readingStatus: "reading" } as Partial<LibraryBook>),
];
const COLLECTIONS = [{ id: "novels", name: "Novels" }] as ShelfSource["collections"];
const store = getDefaultStore();
const PARTS = { ...shelfParts, PluginBlock: NamedPluginBlock };

let app: AppDom;
let registered: { dispose(): void }[];
beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("set_kv", null);
  app.native.answer("delete_kv", null);
  registered = [];
  store.set(pluginsReadyAtom, true);
  store.set(shelfInsteadAtom, null);
  store.set(activeCollectionAtom, null);
  store.set(shelfSelectionAtom, { active: false, ids: [] });
  store.set(shelfViewAtom, { ...DEFAULT_SHELF_VIEW, sort: "title" });
  store.set(shelfScope("shelf").filter, {});
});
afterEach(async () => {
  await act(async () => {
    for (const registration of registered) registration.dispose();
    store.set(pluginsReadyAtom, false);
  });
  await app.cleanup();
});

function offer(block: Pick<RegisteredBlock, "view" | "places"> & Partial<RegisteredBlock>) {
  const id = block.id ?? "block";
  const registration = registerBlockContribution({
    key: `test:${id}`,
    pluginId: "test",
    pluginName: "Test",
    id,
    title: "Authors",
    ...block,
  } as RegisteredBlock);
  registered.push(registration);
  return registration;
}

function Library({ children, page = "shelf" }: { children?: ReactNode; page?: TopNav }) {
  const ignore = () => {};
  return (
    <ShelfSourceContext.Provider
      value={{
        isReady: true,
        books: BOOKS,
        collections: COLLECTIONS,
        onImport: ignore,
        onOpenBook: ignore,
        onRemoveBook: ignore,
        onToggleStar: ignore,
        onUpdateBookMetadata: ignore,
        onBulkRemove: ignore,
        onCreateCollection: async () => null,
        onRenameCollection: ignore,
        onOpenCollection: ignore,
        onDeleteCollection: ignore,
        onSetBooksCollection: ignore,
      }}
    >
      <AppPartsContext.Provider value={PARTS}>
        <PageContext.Provider value={page}>{children ?? <LibraryWorkspace />}</PageContext.Provider>
      </AppPartsContext.Provider>
    </ShelfSourceContext.Provider>
  );
}

/** What one filters by: pressing it changes the page, and it says where the page is. */
const authors =
  (heard: PluginBlockInput[] = []) =>
  (input: PluginBlockInput): PluginView => {
    heard.push(input);
    const chosen = input.scope?.filter.author ?? [];
    return {
      kind: "blocks",
      blocks: [
        { kind: "text", text: `Chosen: ${chosen.join(", ") || "all"}` },
        {
          kind: "actions",
          actions: [...new Set(BOOKS.map(({ author }) => author))].map((author) => ({
            id: author,
            label: author,
            run: () => ({ scope: { filter: { author: chosen.includes(author) ? [] : [author] } } }),
          })),
        },
      ],
    };
  };
const changer = (change: PluginBooksScopeChange) => (): PluginView => ({
  kind: "blocks",
  blocks: [{ kind: "actions", actions: [{ id: "go", label: "Change", run: () => ({ scope: change }) }] }],
});

const shown = () =>
  app.screen
    .queryAllByRole("button", { name: /^Info about / })
    .map((button) => button.getAttribute("aria-label")!.slice("Info about ".length));

test("a block beside the books filters them, sees what the page looks at, and the reader has a way back", async () => {
  const heard: PluginBlockInput[] = [];
  offer({ places: ["shelf.wall:start"], view: authors(heard) });
  await app.render(<Library />);
  await app.screen.findByRole("region", { name: "Authors" });
  expect(heard[0]).toEqual({
    place: "shelf.wall:start",
    scope: { filter: {}, group: "none", order: "title", selected: [] },
  });
  // Emma is in its collection.
  expect(shown()).toEqual(["Persuasion", "Walden"]);

  await app.user.click(app.screen.getByRole("button", { name: "Jane Austen" }));
  // A filter looks into the collections too.
  await eventually(() => expect(shown()).toEqual(["Emma", "Persuasion"]));
  await eventually(() => expect(heard.at(-1)!.scope!.filter).toEqual({ author: ["Jane Austen"] }));
  expect(await app.screen.findByText("Chosen: Jane Austen")).toBeDefined();
  expect(app.screen.getByText("2 of 3 books")).toBeDefined();

  await app.user.click(app.screen.getByRole("button", { name: "Show all" }));
  await eventually(() => expect(shown()).toEqual(["Persuasion", "Walden"]));
});

test("a scope opens a collection, filters by several, and orders and divides the page", async () => {
  const view = { current: changer({ filter: { collection: ["novels"] } }) };
  const registration = offer({
    places: ["shelf.wall:start"],
    state: { revision: 0, visible: true, enabled: true },
    view: () => view.current(),
  });
  let revision = 0;
  const change = async (next: PluginBooksScopeChange) => {
    view.current = changer(next);
    await act(async () => {
      await registration.updateState({ revision: ++revision, visible: true, enabled: true });
    });
    await act(async () => {});
    await app.user.click(await app.screen.findByRole("button", { name: "Change" }));
  };
  await app.render(<Library />);
  await change({ filter: { collection: ["novels"] } });
  await eventually(() => expect(store.get(activeCollectionAtom)).toBe("novels"));
  expect(shown()).toEqual(["Emma"]);
  // An open collection says which one it is; that is no filter to lift.
  expect(app.screen.queryByRole("button", { name: "Show all" })).toBeNull();
  await change({ filter: { collection: ["novels", ""] } });
  await eventually(() => expect(store.get(activeCollectionAtom)).toBeNull());
  await eventually(() => expect(shown()).toEqual(["Emma", "Persuasion", "Walden"]));
  await change({ filter: { collection: [] }, group: "author", order: "author" });
  await eventually(() => expect(store.get(shelfViewAtom)).toMatchObject({ group: "author", sort: "author" }));
  expect(app.screen.getByRole("heading", { name: /Jane Austen/ })).toBeDefined();
});

test("in place of the covers a plugin gets the page's books in order, and shows them as the shelf would", async () => {
  const heard: PluginBlockInput[] = [];
  offer({
    title: "Timeline",
    places: ["shelf.wall:instead"],
    view: (input) => {
      heard.push(input);
      return {
        kind: "blocks",
        blocks: [
          { kind: "heading", text: "This year" },
          { kind: "books", books: [...input.books!].reverse() },
        ],
      };
    },
  });
  await app.render(
    <>
      <ShelfViewMenu />
      <Library />
    </>,
  );
  // Offered, not taken.
  expect(heard).toEqual([]);
  await app.user.click(app.screen.getByRole("button", { name: "Shelf view" }));
  await app.user.click(await app.screen.findByRole("button", { name: "Timeline" }));
  expect(await app.screen.findByRole("heading", { name: "This year" })).toBeDefined();
  expect(heard.at(-1)!.books).toEqual(["emma", "persuasion", "walden"]);
  expect(shown()).toEqual(["Walden", "Persuasion", "Emma"]);
  // They are the page's books: selected like any.
  await act(async () => store.set(shelfSelectionAtom, { active: true, ids: [] }));
  await app.user.click(app.screen.getByRole("button", { name: "Select all" }));
  expect([...store.get(shelfSelectionAtom).ids].sort()).toEqual(["emma", "persuasion", "walden"]);
});

test("the covers stand in for a layout that fails, and for one whose plugin is gone", async () => {
  store.set(shelfViewAtom, { ...DEFAULT_SHELF_VIEW, layout: "test:block" });
  const registration = offer({
    places: ["shelf.wall:instead"],
    view: () => {
      throw new Error("broken");
    },
  });
  await app.render(<Library />);
  await eventually(() => expect(shown()).toHaveLength(2));
  expect(app.screen.getByRole("button", { name: /Novels/ })).toBeDefined();
  await act(async () => registration.dispose());
  expect(shown()).toHaveLength(2);
  // What was chosen is kept for when the plugin is back.
  expect(store.get(shelfViewAtom).layout).toBe("test:block");
});

const OURS: PluginView = {
  kind: "blocks",
  blocks: [
    { kind: "block", block: "shelf.head" },
    { kind: "block", block: "shelf.wall" },
  ],
};

test("a plugin's page of our parts is the library page over again, with a scope of its own", async () => {
  offer({ id: "mine", title: "My shelf", places: ["page"], view: () => OURS });
  const page = pluginPage("test:mine");
  await app.render(
    <Library page={page}>
      <PluginPageHost navKey={page} onExit={() => {}} />
    </Library>,
  );
  await eventually(() => expect(shown()).toEqual(["Persuasion", "Walden"]));
  expect(store.get(shelfPagesAtom).has(page)).toBe(true);
  // Our page has no title over it, and neither has this one.
  expect(app.screen.queryByRole("heading", { name: "My shelf" })).toBeNull();
  await app.user.click(app.screen.getByRole("button", { name: /Novels/ }));
  await eventually(() => expect(shown()).toEqual(["Emma"]));
  expect(store.get(activeCollectionAtom)).toBeNull();
  await app.render(<Library page={page}>{null}</Library>);
  expect(store.get(shelfPagesAtom).has(page)).toBe(true);
  await app.render(<></>);
  expect(store.get(shelfPagesAtom).has(page)).toBe(false);
});

test("our parts stand on a page only, and a view that is not made of them is a page under its title", async () => {
  offer({
    id: "other",
    title: "Wooden shelf",
    places: ["page"],
    view: () => ({ kind: "blocks", blocks: [{ kind: "text", text: "Nothing of yours" }] }),
  });
  offer({ id: "side", title: "Side", places: ["shelf.wall:above"], view: () => OURS });
  const page = pluginPage("test:other");
  await app.render(
    <Library page={page}>
      <PluginPageHost navKey={page} onExit={() => {}} />
    </Library>,
  );
  expect(await app.screen.findByRole("heading", { name: "Wooden shelf" })).toBeDefined();
  expect(store.get(shelfPagesAtom).has(page)).toBe(false);
  await app.render(<Library />);
  await app.screen.findByRole("region", { name: "Side" });
  // Otherwise the wall would hold itself.
  expect(shown()).toEqual(["Persuasion", "Walden"]);
});

test("one drawing that fills its place is the whole page, with no title and nothing around it", async () => {
  let height: "fill" | 300 = "fill";
  const registration = offer({
    id: "case",
    title: "Bookcase",
    places: ["page"],
    state: { revision: 0, visible: true, enabled: true },
    view: () => ({ kind: "blocks", blocks: [{ kind: "drawing", page: "case.html", title: "Case", height }] }),
  });
  const page = pluginPage("test:case");
  await app.render(
    <Library page={page}>
      <PluginPageHost navKey={page} onExit={() => {}} />
    </Library>,
  );
  const title = () => app.screen.queryByRole("heading", { name: "Bookcase" });
  // The view comes a moment after the page, whose title stands until then.
  await eventually(() => expect(title()).toBeNull());
  height = 300;
  await act(async () => {
    await registration.updateState({ revision: 1, visible: true, enabled: true });
  });
  await eventually(() => expect(title()).not.toBeNull());
});

test("in place of the library page a plugin's stands once it is chosen, and ours is back when it fails", async () => {
  let broken = false;
  const registration = offer({
    id: "whole",
    title: "My library",
    places: ["shelf:instead"],
    state: { revision: 0, visible: true, enabled: true },
    view: () => {
      if (broken) throw new Error("broken");
      return { kind: "blocks", blocks: [{ kind: "text", text: "All mine" }] };
    },
  });
  await app.render(<Library />);
  expect(shown()).toHaveLength(2);
  await act(async () => store.set(shelfInsteadAtom, "test:whole"));
  expect(await app.screen.findByText("All mine")).toBeDefined();
  expect(shown()).toEqual([]);
  broken = true;
  await act(async () => {
    await registration.updateState({ revision: 1, visible: true, enabled: true });
  });
  await eventually(() => expect(shown()).toHaveLength(2));
});

test("a block holds another by name, one that is not there is left out, and one that holds itself ends", async () => {
  offer({
    id: "outer",
    title: "Outer",
    places: ["shelf.wall:above"],
    view: () => ({
      kind: "blocks",
      blocks: [
        { kind: "block", block: "test:inner" },
        { kind: "block", block: "gone:block" },
      ],
    }),
  });
  const heard: string[] = [];
  offer({
    id: "inner",
    title: "Inner",
    places: ["stats:above"],
    view: ({ place }) => (
      heard.push(place),
      {
        kind: "blocks",
        blocks: [
          { kind: "text", text: "Within" },
          { kind: "block", block: "test:inner" },
        ],
      }
    ),
  });
  await app.render(<Library />);
  await eventually(() => expect(app.screen.getAllByText("Within")).toHaveLength(3));
  expect(new Set(heard)).toEqual(new Set(["view"]));
});
