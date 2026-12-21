/**
 * The command center (⌘K) as the desktop app runs it: `CommandPalette` with
 * its execution hook, opened and closed through the app's palette state
 * (`commandSearchOpenAtom`) from a header button, over the app's own
 * commands built from a shelf of books and collections. The commands it runs
 * here are the ones that run in the app (`perform`); a failure reaches the
 * reader as the app says it, never as the failure's own text.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore, useAtom } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import type { Collection, LibraryBook } from "@/features/library";
import { commandQueryAtom, commandSearchOpenAtom } from "@/state/ui";
import type { CommandContext, CommandItem } from "../lib/build-commands";
import { CommandPalette } from "./CommandPalette";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // The palette's state is the app's module state: each test starts closed and empty.
  getDefaultStore().set(commandSearchOpenAtom, false);
  getDefaultStore().set(commandQueryAtom, "");
  // jsdom lays nothing out; the palette keeps its highlight in view.
  app.window.HTMLElement.prototype.scrollIntoView = () => {};
});
afterEach(() => app.cleanup());

function book(id: string, title: string, author: string, lastOpenedAt: string): LibraryBook {
  return {
    id,
    title,
    author,
    format: "epub",
    fileName: `${id}.epub`,
    coverUrl: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    lastOpenedAt,
  } as LibraryBook;
}

const books = [
  book("walden", "Walden", "Henry David Thoreau", "2026-12-20T10:00:00.000Z"),
  book("emma", "Emma", "Jane Austen", "2026-12-19T10:00:00.000Z"),
];
const collections: Collection[] = [
  { id: "essays", name: "Essays", createdAt: "2026-12-01T10:00:00.000Z", lastOpenedAt: null },
];

type Calls = { imports: number; folderImports: number };

function context(calls: Calls): CommandContext {
  return {
    activeTopNav: "shelf",
    destinations: [],
    readingBookId: null,
    shelfView: { layout: "grid", group: "none", sort: "recent" },
    collections,
    books,
    importBook: () => {
      calls.imports++;
    },
    importFolder: () => {
      calls.folderImports++;
    },
  };
}

/** The header's search button and the palette it opens, as App wires them. */
function Palette({ ctx, extraItems }: { ctx: CommandContext; extraItems?: CommandItem[] }) {
  const [open, setOpen] = useAtom(commandSearchOpenAtom);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Search
      </button>
      <CommandPalette isOpen={open} onClose={() => setOpen(false)} ctx={ctx} extraItems={extraItems} />
    </>
  );
}

const search = () => app.screen.getByRole("combobox", { name: "Search books, collections, commands…" });
/**
 * Whether `element` has focus. Compared, not matched with `toBe`: a failed
 * match prints both elements with React's fibers, which takes seconds.
 */
const focused = (element: Element) => app.document.activeElement === element;

async function openPalette() {
  await app.user.click(app.screen.getByRole("button", { name: "Search" }));
  // The search takes focus once the panel is up.
  await eventually(() => expect(focused(search())).toBe(true));
}

test("with no book open the palette offers none of the reading AI's actions on a book", async () => {
  await app.render(<Palette ctx={context({ imports: 0, folderImports: 0 })} />);
  await openPalette();

  // On by default, but each acts on the open book (its chapter or selection).
  await app.user.type(search(), "summarize chapter");
  expect(app.screen.queryByRole("option", { name: /Summarize chapter/ })).toBeNull();
  await app.user.clear(search());
  await app.user.type(search(), "explain selection");
  expect(app.screen.queryByRole("option", { name: /Explain selection/ })).toBeNull();
});
