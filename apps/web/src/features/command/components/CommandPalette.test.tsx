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
import { AppError, ERR_DB_LOCKED } from "@read-aware/core";
import { wait } from "@read-aware/ui/testing";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import type { Collection, LibraryBook } from "@/features/library";
import { commandQueryAtom, commandSearchOpenAtom } from "@/state/ui";
import { registerSearchSourceContribution } from "@/features/plugins/state/contributions";
import type { RegisteredSearchSource } from "@/features/plugins/runtime";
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

/** A plugin command whose run the test settles. */
function heldCommand(title: string) {
  const runs: Array<{ resolve: () => void; reject: (error: unknown) => void; signal?: AbortSignal }> = [];
  const item: CommandItem = {
    id: `plugin-command-${title}`,
    kind: "action",
    group: "plugins",
    title,
    icon: null,
    perform: (signal) =>
      new Promise<void>((resolve, reject) => {
        runs.push({ resolve, reject, signal });
      }),
  };
  return { item, runs };
}

const search = () => app.screen.getByRole("combobox", { name: "Search books, collections, commands…" });
/**
 * Whether `element` has focus. Compared, not matched with `toBe`: a failed
 * match prints both elements with React's fibers, which takes seconds.
 */
const focused = (element: Element) => app.document.activeElement === element;
const highlighted = () => app.screen.getAllByRole("option").find((option) => option.ariaSelected === "true");

async function openPalette() {
  await app.user.click(app.screen.getByRole("button", { name: "Search" }));
  // The search takes focus once the panel is up.
  await eventually(() => expect(focused(search())).toBe(true));
}

test("the palette is a combobox over its options, and its active option is the one highlighted", async () => {
  await app.render(<Palette ctx={context({ imports: 0, folderImports: 0 })} />);
  await openPalette();

  const combobox = search();
  const listbox = app.screen.getByRole("listbox");
  expect(combobox.getAttribute("aria-expanded")).toBe("true");
  expect(combobox.getAttribute("aria-controls")).toBe(listbox.id);
  expect(combobox.getAttribute("aria-activedescendant")).toBe(highlighted()!.id);

  await app.user.keyboard("{ArrowDown}");
  expect(combobox.getAttribute("aria-activedescendant")).toBe(highlighted()!.id);
  expect(app.screen.getAllByRole("option").indexOf(highlighted()!)).toBe(1);
  // Up from the first option wraps to the last.
  await app.user.keyboard("{ArrowUp}{ArrowUp}");
  expect(highlighted() === app.screen.getAllByRole("option").at(-1)).toBe(true);
});

test("typing a query highlights its best match, so Enter runs what was searched for", async () => {
  const calls = { imports: 0, folderImports: 0 };
  await app.render(<Palette ctx={context(calls)} />);
  await openPalette();
  // Wandered down the list before deciding what to look for.
  await app.user.keyboard("{ArrowDown}{ArrowDown}");

  // "book" matches five options; its best, Import book, lists first.
  await app.user.type(search(), "book");
  expect(highlighted()?.textContent).toStartWith("Import book");
  await app.user.keyboard("{Enter}");

  expect(calls).toEqual({ imports: 1, folderImports: 0 });
  expect(app.screen.queryByRole("dialog")).toBeNull();
});

test("the highlight stays on its command while the library changes under the open palette", async () => {
  const calls = { imports: 0, folderImports: 0 };
  await app.render(<Palette ctx={context(calls)} />);
  await openPalette();
  await app.user.type(search(), "e");
  while (!highlighted()?.textContent?.startsWith("Walden")) await app.user.keyboard("{ArrowDown}");

  // A book is imported meanwhile: it lists between Emma and Walden, where Walden was.
  const imported = book("eclogues", "Eclogues", "Virgil", "2026-12-21T10:00:00.000Z");
  await app.render(<Palette ctx={{ ...context(calls), books: [imported, ...books] }} />);

  expect(app.screen.getAllByRole("option")[1]!.textContent).toStartWith("Eclogues");
  expect(highlighted()?.textContent).toStartWith("Walden");
});

test("a query that matches nothing says so instead of listing options, and Enter runs nothing", async () => {
  const calls = { imports: 0, folderImports: 0 };
  await app.render(<Palette ctx={context(calls)} />);
  await openPalette();

  await app.user.type(search(), "zzzzqx");
  expect(app.screen.queryByRole("listbox")).toBeNull();
  expect(search().getAttribute("aria-expanded")).toBe("false");
  expect(search().hasAttribute("aria-activedescendant")).toBe(false);
  expect(app.screen.getByText("No matches for “zzzzqx”")).toBeDefined();
  await app.user.keyboard("{Enter}");

  expect(calls).toEqual({ imports: 0, folderImports: 0 });
  expect(app.screen.getByRole("dialog")).toBeDefined();
});

test("Escape closes the palette and puts focus back where it was", async () => {
  await app.render(<Palette ctx={context({ imports: 0, folderImports: 0 })} />);
  const trigger = app.screen.getByRole("button", { name: "Search" });
  await openPalette();

  await app.user.keyboard("{Escape}");

  expect(app.screen.queryByRole("dialog")).toBeNull();
  expect(focused(trigger)).toBe(true);
});

test("running a command puts focus back where it was", async () => {
  await app.render(<Palette ctx={context({ imports: 0, folderImports: 0 })} />);
  const trigger = app.screen.getByRole("button", { name: "Search" });
  await openPalette();

  await app.user.type(search(), "import book");
  await app.user.keyboard("{Enter}");

  expect(app.screen.queryByRole("dialog")).toBeNull();
  expect(focused(trigger)).toBe(true);
});

test("a command that fails keeps the palette open and says why in the app's words", async () => {
  const command = heldCommand("Sync highlights");
  await app.render(<Palette ctx={context({ imports: 0, folderImports: 0 })} extraItems={[command.item]} />);
  await openPalette();
  await app.user.type(search(), "sync highlights");

  await app.user.keyboard("{Enter}");
  await eventually(() => expect(command.runs).toHaveLength(1));
  expect(app.screen.getByRole("dialog").getAttribute("aria-busy")).toBe("true");
  // Enter again while it runs starts nothing new.
  await app.user.keyboard("{Enter}");
  expect(command.runs).toHaveLength(1);

  command.runs[0]!.reject(new AppError(ERR_DB_LOCKED, "database is locked", { retryable: true }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  // Done running: the options can be run again.
  await eventually(() => expect(app.screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false"));
  expect(highlighted()?.ariaDisabled).toBeNull();
  // The palette is still there to run it again.
  await app.user.keyboard("{Enter}");
  await eventually(() => expect(command.runs).toHaveLength(2));
  command.runs[1]!.resolve();
  // Compared, not matched: a failed match prints the dialog with its fibers, which outlasts the wait.
  await eventually(() => expect(app.screen.queryByRole("dialog") === null).toBe(true));
});

test("closing the palette while a command runs cancels it, and its late failure says nothing", async () => {
  const command = heldCommand("Sync highlights");
  await app.render(<Palette ctx={context({ imports: 0, folderImports: 0 })} extraItems={[command.item]} />);
  await openPalette();
  await app.user.type(search(), "sync highlights");
  await app.user.keyboard("{Enter}");
  await eventually(() => expect(command.runs).toHaveLength(1));

  await app.user.keyboard("{Escape}");
  expect(command.runs[0]!.signal?.aborted).toBe(true);
  command.runs[0]!.reject(new AppError(ERR_DB_LOCKED, "database is locked", { retryable: true }));
  await wait(0);

  expect(app.screen.queryByRole("dialog")).toBeNull();
  expect(app.screen.queryByRole("status")).toBeNull();
});

test("a disabled option is skipped by the arrows and runs neither by Enter nor by click", async () => {
  let runs = 0;
  const disabled: CommandItem = {
    id: "plugin-command-disabled",
    kind: "action",
    group: "plugins",
    title: "Sync highlights",
    icon: null,
    disabled: true,
    perform: () => {
      runs++;
    },
  };
  const enabled: CommandItem = { ...disabled, id: "plugin-command-enabled", title: "Sync notes", disabled: false };
  const last: CommandItem = { ...enabled, id: "plugin-command-last", title: "Set up sync" };
  await app.render(<Palette ctx={context({ imports: 0, folderImports: 0 })} extraItems={[disabled, enabled, last]} />);
  await openPalette();
  await app.user.type(search(), "sync");

  const options = app.screen.getAllByRole("option");
  const off = options.find((option) => option.textContent?.includes("Sync highlights"))!;
  expect(off.ariaDisabled).toBe("true");
  expect(options.map((option) => option.textContent)).toEqual(["Sync notes↵", "Sync highlights", "Set up sync"]);
  expect(highlighted()?.textContent).toContain("Sync notes");
  await app.user.keyboard("{ArrowDown}");
  expect(highlighted()?.textContent).toContain("Set up sync");
  await app.user.keyboard("{ArrowUp}");
  expect(highlighted()?.textContent).toContain("Sync notes");
  await app.user.click(off);

  expect(runs).toBe(0);
  expect(app.screen.getByRole("dialog")).toBeDefined();
});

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

test("reopening the palette starts from an empty search with the first option highlighted", async () => {
  await app.render(<Palette ctx={context({ imports: 0, folderImports: 0 })} />);
  await openPalette();
  await app.user.type(search(), "walden");
  await app.user.keyboard("{Escape}");

  await openPalette();

  expect((search() as HTMLInputElement).value).toBe("");
  expect(highlighted() === app.screen.getAllByRole("option")[0]).toBe(true);
});

/** The phone the app runs on, for the length of a test. */
function onPhone(): () => void {
  const saved = Object.getOwnPropertyDescriptor(app.window.navigator, "userAgent");
  Object.defineProperty(app.window.navigator, "userAgent", {
    configurable: true,
    value: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15",
  });
  return () => {
    if (saved) Object.defineProperty(app.window.navigator, "userAgent", saved);
    else Reflect.deleteProperty(app.window.navigator, "userAgent");
  };
}
const phoneSearch = () => app.screen.getByRole("combobox", { name: "Search books and notes…" });
const optionTexts = () => app.screen.getAllByRole("option").map((option) => option.textContent?.replace("↵", ""));

/** The store's search over the reader's marks, answering what `find` does for a query. */
function marks(find: (query: string, kind: "highlight" | "note") => unknown[]) {
  app.native.answer("annotations_page", ({ input }: { input: { query: string; kind: "highlight" | "note" } }) => ({
    items: find(input.query, input.kind),
    nextCursor: null,
    consistency: "live",
  }));
}
const mark = (id: string, type: "highlight" | "note", bookId: string, text: string, content?: string) => ({
  id,
  type,
  bookId,
  text,
  ...(type === "note" ? { content } : { color: "yellow", style: "highlight" }),
  cfiRange: `epubcfi(/6/4!/${id})`,
  chapterHref: null,
  createdAt: `2026-12-0${id}T10:00:00.000Z`,
  updatedAt: `2026-12-0${id}T10:00:00.000Z`,
});

test("a phone's search opens on the books last read and the collections, without a list of commands", async () => {
  const restore = onPhone();
  try {
    await app.render(<Palette ctx={context({ imports: 0, folderImports: 0 })} />);
    await app.user.click(app.screen.getByRole("button", { name: "Search" }));
    expect(phoneSearch()).toBeDefined();
    expect(optionTexts()).toEqual(["WaldenHenry David Thoreau", "EmmaJane Austen", "EssaysCollection"]);

    // A library with nothing in it still offers what fills it.
    await app.render(<Palette ctx={{ ...context({ imports: 0, folderImports: 0 }), books: [], collections: [] }} />);
    expect(optionTexts()).toContain("Import book");
  } finally {
    restore();
  }
});

test("a phone's search finds books, then notes, ahead of the commands that match", async () => {
  const restore = onPhone();
  marks((query, kind) =>
    query !== "walden"
      ? []
      : kind === "note"
        ? [mark("2", "note", "emma", "a quoted line", "Compare with Walden"), mark("3", "note", "gone", "", "Walden")]
        : [mark("1", "highlight", "walden", "I went to the woods")],
  );
  const command = heldCommand("Export Walden");
  try {
    await app.render(<Palette ctx={context({ imports: 0, folderImports: 0 })} extraItems={[command.item]} />);
    await app.user.click(app.screen.getByRole("button", { name: "Search" }));
    await app.user.type(phoneSearch(), "walden");

    // The mark of a book no longer in the library is left out.
    await eventually(() =>
      expect(optionTexts()).toEqual([
        "WaldenHenry David Thoreau",
        "Compare with WaldenEmma",
        "I went to the woodsWalden",
        "Export Walden",
      ]),
    );
  } finally {
    restore();
  }
});

test("a phone's search that could not read the notes says so beside what it found, never as no matches", async () => {
  const restore = onPhone();
  app.native.fail("annotations_page", "db/locked", "database is locked");
  try {
    await app.render(<Palette ctx={context({ imports: 0, folderImports: 0 })} />);
    await app.user.click(app.screen.getByRole("button", { name: "Search" }));
    await app.user.type(phoneSearch(), "zzzzqx");
    const alert = await app.screen.findByRole("alert");
    expect(alert.textContent).toBe("ReadAware is busy with your library. Try again in a moment.");
    expect(app.screen.queryByText("No matches for “zzzzqx”")).toBeNull();
  } finally {
    restore();
  }
});

/** A plugin's own search, as its registration stands in the palette. */
function searchSource(id: string, title: string, found: RegisteredSearchSource["search"]) {
  const opened: string[] = [];
  const registration = registerSearchSourceContribution({
    key: `plugin:${id}`,
    pluginId: "plugin",
    pluginName: "Plugin",
    id,
    title,
    search: found,
    open: ({ id: result }) => {
      opened.push(result);
    },
  });
  return { opened, remove: () => registration.dispose() };
}

test("what a plugin keeps is found under its own title, after the library's, and opened by the plugin", async () => {
  const asked: { query: string; limit: number }[] = [];
  const words = searchSource("words", "Saved words", (input) => {
    asked.push(input);
    return [{ id: "w1", title: "pond", detail: "Walden has one" }];
  });
  try {
    await app.render(<Palette ctx={context({ imports: 0, folderImports: 0 })} />);
    await openPalette();
    await app.user.type(search(), "walden");
    await eventually(() => expect(optionTexts()).toEqual(["WaldenHenry David Thoreau", "pondWalden has one"]));
    // Once the typing paused, not at each letter.
    expect(asked).toEqual([{ query: "walden", limit: 10 }]);
    expect(app.screen.getByRole("group", { name: "Saved words" })).toBeDefined();
    await app.user.click(app.screen.getByRole("option", { name: /^pond/ }));
    await eventually(() => expect(words.opened).toEqual(["w1"]));
    expect(app.screen.queryByRole("combobox")).toBeNull();
  } finally {
    words.remove();
  }
});

test("a plugin that could not search is told beside what the others found, never as no matches", async () => {
  const words = searchSource("words", "Saved words", () => [{ id: "w1", title: "zzzzqx" }]);
  const broken = searchSource("broken", "Broken", () => {
    throw new AppError(ERR_DB_LOCKED, "database is locked", { retryable: true });
  });
  try {
    await app.render(<Palette ctx={context({ imports: 0, folderImports: 0 })} />);
    await openPalette();
    await app.user.type(search(), "zzzzqx");
    const alert = await app.screen.findByRole("alert");
    expect(alert.textContent).toBe("ReadAware is busy with your library. Try again in a moment.");
    expect(optionTexts()).toEqual(["zzzzqx"]);
    words.remove();
    await eventually(() => expect(app.screen.queryAllByRole("option")).toHaveLength(0));
    expect(app.screen.queryByText("No matches for “zzzzqx”")).toBeNull();
  } finally {
    words.remove();
    broken.remove();
  }
});
