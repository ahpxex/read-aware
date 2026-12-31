/**
 * The reader's chrome as the desktop app runs it: `ReaderShellOverlay` over an
 * open reading session, with the reader's controls and panel service bound to
 * it, the library's bookmarks and marks read from the native shell, and the
 * layout a window of the test's width gets. The page behind it is not here:
 * the session answers a jump without moving anything.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act, useLayoutEffect, type ComponentProps } from "react";
import type { ReadingLocation, ReadingModeSnapshot, ReadingTarget } from "@read-aware/core";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { sentenceMode } from "@tests/fixtures/sentence-mode";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { readingRuntime } from "@/domain/reading-runtime";
import { BookChatProvider } from "@/features/ai/components/BookChatProvider";
import type { LibraryBook } from "@/features/library";
import { MENU_CONFIG_KEY } from "@/features/menus/state/menu-config";
import { READER_TOOLBAR_PLACEMENT_KEY } from "@/features/menus/state/bar-placement";
import { pluginDialogAtom } from "@/features/plugins/state/plugin-dialog";
import { pluginsReadyAtom } from "@/features/plugins/state/installed-plugins";
import { registerHeaderActionContribution } from "@/features/plugins/state/contributions";
import { getReaderPanelLayout } from "@/features/reader/lib/reader-panel-layout";
import type { PluginPageContent, PluginView } from "@/features/plugins/lib/plugin-types";
import { buildPluginContext } from "@/features/plugins/runtime/plugin-context";
import { decodePluginCallbacks, PluginCallbackRegistry } from "@/features/plugins/runtime/plugin-callback-wire";
import { BACK_REQUEST_EVENT, claimBackRequest } from "@/platform/back-navigation";
import { JUMP_RETURN_SHOWN_MS } from "../hooks/useJumpReturn";
import { useReaderControls } from "../hooks/useReaderControls";
import { DEFAULT_PANEL_LAYOUT, updateReaderPanelLayout } from "../lib/reader-panel-layout";
import { pageContentPlacements } from "../lib/page-content-choice";
import { setReaderPinned } from "../lib/reader-pins";
import type { ReadingCursor, TocEntry } from "../lib/reader-types";
import { ReaderShellOverlay } from "./ReaderShellOverlay";

const book: LibraryBook = { ...libraryBookRow("book-shell", { title: "Pale Fire" }), coverUrl: null };
const toc: TocEntry[] = [
  { id: "t1", href: "foreword.xhtml", label: "Foreword", depth: 0, spineIndex: 0, fraction: 0 },
  { id: "t2", href: "poem.xhtml", label: "Canto One", depth: 0, spineIndex: 1, fraction: 0.2 },
];
const place = (patch: Partial<ReadingLocation> = {}): ReadingLocation => ({
  bookId: book.id,
  contentVersion: "v1",
  cfi: "epubcfi(/6/4!/4/2)",
  href: "poem.xhtml",
  ...patch,
});

let app: AppDom;
/** What the overlay asked its owner for, in order. */
let asked: unknown[];
/** The places the open book was sent to. */
let jumps: ReadingTarget[];
let endSession: () => void;

async function installWindow(width = 1024) {
  app = await installAppDom({ width });
  // jsdom lays nothing out: every box is given the window's size, for the
  // lists that mount only the rows in view and the toolbar that counts its slots.
  Object.defineProperties(app.window.Element.prototype, {
    clientWidth: { configurable: true, get: () => width },
    clientHeight: { configurable: true, get: () => 700 },
  });
  // Nor does it compute a `max()` padding, which the toolbar's width is less of.
  const computed = globalThis.getComputedStyle;
  globalThis.getComputedStyle = (element, pseudo) =>
    Object.defineProperties(computed(element, pseudo), {
      paddingLeft: { configurable: true, value: "0px" },
      paddingRight: { configurable: true, value: "0px" },
    });
  app.native
    .answer("set_kv", null)
    .answer("annotations_list", [])
    .answer("bookmarks_list", [])
    .answer("list_system_fonts", [])
    // The book search reads the contents of the file, which is not there.
    .answer("library_get_book", null)
    .answer("ai_chat_load", [])
    .answer("ai_chat_marks", [])
    .answer("ai_chat_book_threads", { messages: [], marks: [] });
  await updateReaderPanelLayout(book.id, () => DEFAULT_PANEL_LAYOUT);
  await seedLocalKV({ [MENU_CONFIG_KEY]: null });
  await setReaderPinned("header", false);
  await setReaderPinned("left", false);
}

beforeEach(() => {
  asked = [];
  jumps = [];
  endSession = () => {};
});
afterEach(async () => {
  try {
    await app.cleanup();
  } finally {
    endSession();
  }
});

/** The overlay as the reader workspace runs it, over the test's session. */
function Reader({ sessionId, ...props }: Partial<ComponentProps<typeof ReaderShellOverlay>> & { sessionId: string }) {
  const { controls, visible, origin } = useReaderControls();
  useLayoutEffect(() => readingRuntime.bindControls(sessionId, controls), [controls, sessionId]);
  return (
    <BookChatProvider bookId={book.id} bookTitle={book.title} readingCursor={props.readingCursor}>
      <ReaderShellOverlay
        visible={visible}
        visibilityOrigin={origin}
        onBack={() => asked.push("back")}
        book={book}
        progress={0.62}
        currentPage={298}
        totalPages={480}
        tocEntries={toc}
        currentChapterHref="poem.xhtml"
        onChapterSelect={(href) => asked.push(["chapter", href])}
        onSeek={(fraction) => asked.push(["seek", fraction])}
        {...props}
      />
    </BookChatProvider>
  );
}

/** Opens the book with the chrome showing. */
async function openReader(props: Partial<ComponentProps<typeof ReaderShellOverlay>> = {}) {
  const sessionId = readingRuntime.begin(book.id);
  endSession = () => readingRuntime.closed();
  readingRuntime.attach(
    sessionId,
    {
      navigate: async (target) => {
        jumps.push(target);
        return place({ cfi: target.cfi });
      },
      step: async () => place(),
    },
    place(),
  );
  const show = (next: typeof props) => app.render(<Reader sessionId={sessionId} {...next} />);
  await show(props);
  await act(async () => {
    await readingRuntime.setControls(true, undefined, { sessionId });
  });
  return { sessionId, show };
}

const button = (name: string | RegExp) => app.screen.getByRole("button", { name });
/** The panel is on screen: hidden ones stay in the page, out of reach (`inert`). */
const shown = (panel: HTMLElement) => panel.closest("[inert]") === null;
const dock = (name: string) => app.screen.getByRole("region", { name });
/** A dialog, or a phone's sheet, of that name is open. */
const dialogOpen = (name: string) => app.screen.queryByRole("dialog", { name }) !== null;
/** One back gesture, as Android's shell sends it; true when the reader took it. */
async function back() {
  const event = new app.window.Event(BACK_REQUEST_EVENT, { cancelable: true });
  await act(async () => claimBackRequest(event));
  return event.defaultPrevented;
}
const showChrome = () =>
  act(async () => {
    await readingRuntime.setControls(true, undefined, { bookId: book.id });
  });
const press = async (name: string) => app.user.click(button(name));

test("the header's contents and notes buttons show one left panel at a time, and hide the one showing", async () => {
  await installWindow();
  await openReader();
  await press("Table of contents");
  await eventually(() => expect(shown(dock("Table of contents"))).toBe(true));
  expect(button("Table of contents").getAttribute("aria-pressed")).toBe("true");

  await press("Notes");
  await eventually(() => expect(shown(dock("Notes"))).toBe(true));
  await eventually(() => expect(button("Table of contents").getAttribute("aria-pressed")).toBe("false"));
  expect(button("Notes").getAttribute("aria-pressed")).toBe("true");

  // Back to the contents: the notes give way.
  await press("Table of contents");
  await eventually(() => expect(shown(dock("Table of contents"))).toBe(true));
  expect(button("Notes").getAttribute("aria-pressed")).toBe("false");

  // The button of the panel on screen hides it, leaving neither.
  await press("Table of contents");
  await eventually(() => expect(shown(dock("Table of contents"))).toBe(false));
  expect(button("Table of contents").getAttribute("aria-pressed")).toBe("false");
  expect(button("Notes").getAttribute("aria-pressed")).toBe("false");
});

test("a chapter chosen from the docked contents is opened, and the contents stay", async () => {
  await installWindow();
  await openReader();
  await press("Table of contents");
  await eventually(() => expect(shown(dock("Table of contents"))).toBe(true));
  await app.user.click(app.within(dock("Table of contents")).getByRole("button", { name: "Foreword" }));
  expect(asked).toEqual([["chapter", "foreword.xhtml"]]);
  expect(shown(dock("Table of contents"))).toBe(true);
});

test("a dock's own close button, and the way back to the shelf", async () => {
  await installWindow();
  await openReader();
  await press("Chat");
  await eventually(() => expect(shown(dock("Chat"))).toBe(true));
  expect(button("Chat").getAttribute("aria-pressed")).toBe("true");
  await press("Close chat");
  await eventually(() => expect(shown(dock("Chat"))).toBe(false));
  expect(button("Chat").getAttribute("aria-pressed")).toBe("false");
  await press("Notes");
  await eventually(() => expect(shown(dock("Notes"))).toBe(true));
  await press("Close notes");
  await eventually(() => expect(shown(dock("Table of contents"))).toBe(false));
  await press("Back to shelf");
  expect(asked).toEqual(["back"]);
});

test("a pinned top bar stays when the chrome hides; unpinned, it goes with it", async () => {
  await installWindow();
  const { sessionId } = await openReader();
  const setChrome = (visible: boolean) =>
    act(async () => {
      await readingRuntime.setControls(visible, undefined, { sessionId });
    });
  await press("Pin the top bar");
  const pin = await app.screen.findByRole("button", { name: "Unpin the top bar", pressed: true });
  await setChrome(false);
  expect(shown(pin)).toBe(true);
  // Unpinning brings the chrome back rather than taking the bar from under the pointer.
  await app.user.click(pin);
  const unpinned = await app.screen.findByRole("button", { name: "Pin the top bar", pressed: false });
  expect(shown(unpinned)).toBe(true);
  await setChrome(false);
  expect(shown(unpinned)).toBe(false);
});

test("the header names the book and where the reader is in it, and its bar seeks", async () => {
  await installWindow();
  await openReader();
  expect(app.screen.getByText("Pale Fire")).toBeDefined();
  expect(app.screen.getByText("298 / 480 · 62%")).toBeDefined();
  const bar = app.screen.getByRole("slider", { name: "Reading position" });
  expect(bar.getAttribute("aria-valuetext")).toBe("298 / 480 · 62%");
  await act(async () => bar.focus());
  await app.user.keyboard("{End}");
  expect(asked).toEqual([["seek", 1]]);
});

test("actions arranged into More run from it, plugins' own ones too", async () => {
  await installWindow();
  const opened: unknown[] = [];
  const plugin = registerHeaderActionContribution({
    key: "word-counter:count",
    pluginId: "word-counter",
    pluginName: "Word counter",
    id: "count",
    title: { default: "Count the words" },
    surface: "reader",
    view: (input) => {
      opened.push(input.book);
      return { kind: "markdown", markdown: "298 pages" };
    },
  });
  try {
    const readerHeader = {
      visible: ["core:bookmark"],
      overflow: ["core:chat", "core:find", "core:appearance", "plugin:word-counter:count"],
    };
    await seedLocalKV({ [MENU_CONFIG_KEY]: JSON.stringify({ readerHeader }) });
    await openReader();
    expect(app.screen.queryByRole("button", { name: "Chat" })).toBeNull();

    await press("More");
    await press("Chat");
    await eventually(() => expect(shown(dock("Chat"))).toBe(true));

    // Without a button in the bar to hang from, the search and appearance open as dialogs.
    await press("More");
    await press("Search this book");
    const search = await app.screen.findByRole("dialog", { name: "Search this book" });
    await app.user.click(app.within(search).getByRole("button", { name: "Cancel" }));
    await eventually(() => expect(dialogOpen("Search this book")).toBe(false));
    await press("More");
    await press("Appearance");
    expect(await app.screen.findByRole("dialog", { name: "Reading appearance" })).toBeDefined();
    await app.user.keyboard("{Escape}");
    await eventually(() => expect(dialogOpen("Reading appearance")).toBe(false));

    await press("More");
    await press("Count the words");
    await eventually(() => expect(opened).toEqual([{ id: book.id, title: "Pale Fire", author: "" }]));
  } finally {
    await act(async () => plugin.dispose());
    await act(async () => getDefaultStore().set(pluginDialogAtom, null));
  }
});

/** A plugin that keeps a panel of words, and what became of it. */
function wordsPanel(view: () => PluginView | Promise<PluginView>, running = new AbortController()) {
  // Its callbacks cross the bridge, as those of any running plugin do.
  const registry = new PluginCallbackRegistry();
  const wire = <T,>(value: T): T =>
    decodePluginCallbacks(
      structuredClone(registry.encode(value)),
      async (handle, args) => wire(await registry.invoke(handle, args)),
      (handles) => registry.release(handles),
      running.signal,
    ) as T;
  return registerHeaderActionContribution({
    key: "dictionary:book-words",
    pluginId: "dictionary",
    pluginName: "Dictionary",
    id: "book-words",
    title: { default: "Words" },
    surface: "reader",
    presentation: "panel",
    view: async () => wire(await view()),
  });
}

test("a plugin's panel stands in the chat's place, live while it is seen, and gives way to the chat", async () => {
  await installWindow();
  getDefaultStore().set(pluginsReadyAtom, true);
  let live = 0;
  const plugin = wordsPanel(() => ({
    kind: "list",
    items: [{ id: "dilemma", title: "dilemma", subtitle: "A choice between two bad ends" }],
    live: {
      subscribe: () => {
        live++;
        return {
          dispose: () => {
            live--;
          },
        };
      },
    },
  }));
  try {
    const readerHeader = {
      visible: ["core:chat", "plugin:dictionary:book-words"],
      overflow: ["core:bookmark", "core:find", "core:appearance"],
    };
    await seedLocalKV({ [MENU_CONFIG_KEY]: JSON.stringify({ readerHeader }) });
    await openReader();
    await press("Words");
    await eventually(() => expect(shown(dock("Words"))).toBe(true));
    const panel = app.within(dock("Words"));
    expect(await panel.findByText("A choice between two bad ends")).toBeDefined();
    expect(app.screen.getByRole("button", { name: "Words", pressed: true })).toBeDefined();
    expect(app.screen.queryByRole("region", { name: "Chat" })).toBeNull();
    await eventually(() => expect(live).toBe(1));

    // With the controls it goes out of sight, and hears of nothing until it is back.
    await act(async () => {
      await readingRuntime.setControls(false);
    });
    await eventually(() => expect(live).toBe(0));
    await showChrome();
    await eventually(() => expect(live).toBe(1));
    expect(panel.getByText("A choice between two bad ends")).toBeDefined();

    await press("Chat");
    await eventually(() => expect(shown(dock("Chat"))).toBe(true));
    await eventually(() => expect(live).toBe(0));
    await press("Words");
    await eventually(() => expect(shown(dock("Words"))).toBe(true));
    await app.user.click(app.within(dock("Words")).getByRole("button", { name: "Close panel" }));
    await eventually(() => expect(app.screen.queryByRole("region", { name: "Words" })).toBeNull());
    expect(live).toBe(0);
  } finally {
    await act(async () => plugin.dispose());
    getDefaultStore().set(pluginsReadyAtom, false);
  }
});

test("a panel goes with its plugin and is back when the plugin is", async () => {
  await installWindow();
  getDefaultStore().set(pluginsReadyAtom, true);
  const words = (): PluginView => ({
    kind: "list",
    items: [{ id: "dilemma", title: "dilemma", onSelect: () => undefined }],
  });
  const running = new AbortController();
  const first = wordsPanel(words, running);
  let second: typeof first | undefined;
  try {
    await openReader();
    await press("More");
    await press("Words");
    expect(await app.within(dock("Words")).findByText("dilemma")).toBeDefined();
    // As an update or quitting the app stops it: its views end first, then its actions go.
    await act(async () => running.abort());
    await act(async () => first.dispose());
    await eventually(() => expect(app.screen.queryByRole("region", { name: "Words" })).toBeNull());
    expect(getReaderPanelLayout(book.id).pluginPanel).toBe("dictionary:book-words");
    await act(async () => void (second = wordsPanel(words)));
    await eventually(() => expect(shown(dock("Words"))).toBe(true));
    expect(await app.within(dock("Words")).findByText("dilemma")).toBeDefined();
  } finally {
    await act(async () => second?.dispose());
    getDefaultStore().set(pluginsReadyAtom, false);
  }
});

test("a panel that could not be read says so in its place, and is read again on request", async () => {
  await installWindow();
  getDefaultStore().set(pluginsReadyAtom, true);
  let fails = true;
  const plugin = wordsPanel(async () => {
    if (fails) throw Object.assign(new Error("RAW private failure"), { code: "db/locked" });
    return { kind: "list", items: [{ id: "dilemma", title: "dilemma" }] };
  });
  try {
    await openReader();
    await press("More");
    await press("Words");
    await eventually(() => expect(shown(dock("Words"))).toBe(true));
    const panel = app.within(dock("Words"));
    const retry = await panel.findByRole("button", { name: "Try again" });
    expect(dock("Words").textContent).not.toContain("RAW");
    fails = false;
    await app.user.click(retry);
    expect(await panel.findByText("dilemma")).toBeDefined();
  } finally {
    await act(async () => plugin.dispose());
    getDefaultStore().set(pluginsReadyAtom, false);
  }
});

test("on a phone a plugin's panel is a sheet, which the back gesture closes", async () => {
  await installWindow(390);
  getDefaultStore().set(pluginsReadyAtom, true);
  const plugin = wordsPanel(() => ({ kind: "list", items: [{ id: "dilemma", title: "dilemma" }] }));
  try {
    await openReader();
    await press("More");
    await press("Words");
    await eventually(() => expect(dialogOpen("Words")).toBe(true));
    expect(await app.screen.findByText("dilemma")).toBeDefined();
    expect(await back()).toBe(true);
    await eventually(() => expect(dialogOpen("Words")).toBe(false));
  } finally {
    await act(async () => plugin.dispose());
    getDefaultStore().set(pluginsReadyAtom, false);
  }
});

test("a phone's back gesture closes the panel over the page before it leaves the book", async () => {
  await installWindow(390);
  await openReader();

  for (const panel of ["Notes", "Table of contents", "Search this book"]) {
    await press(panel);
    await eventually(() => expect(dialogOpen(panel)).toBe(true));
    expect(await back()).toBe(true);
    await eventually(() => expect(dialogOpen(panel)).toBe(false));
    await showChrome();
  }

  await press("Reading appearance");
  await eventually(() => expect(button("Reading appearance").getAttribute("aria-expanded")).toBe("true"));
  expect(await back()).toBe(true);
  await eventually(() => expect(button("Reading appearance").getAttribute("aria-expanded")).toBe("false"));

  await press("Chat");
  await eventually(() => expect(shown(dock("Chat"))).toBe(true));
  expect(await back()).toBe(true);
  await eventually(() => expect(shown(dock("Chat"))).toBe(false));

  // Nothing over the page: back is the app's, to leave the book.
  expect(await back()).toBe(false);
});

test("a phone's chat is a page over the reader's bars, with its own way back to the book", async () => {
  await installWindow(390);
  await openReader();
  await press("Chat");
  await eventually(() => expect(shown(dock("Chat"))).toBe(true));
  // The bars wait under it, out of reach.
  expect(shown(button("Back to shelf"))).toBe(false);
  expect(shown(button("Table of contents"))).toBe(false);
  expect(app.within(dock("Chat")).getByText(book.title)).toBeDefined();

  await app.user.click(app.within(dock("Chat")).getByRole("button", { name: "Back to the book" }));
  await eventually(() => expect(shown(dock("Chat"))).toBe(false));
  expect(shown(button("Back to shelf"))).toBe(true);
  expect(shown(button("Table of contents"))).toBe(true);
  expect(asked).toEqual([]);
});

test("a wide window's back gesture leaves the book with its docks as they are", async () => {
  await installWindow();
  await openReader();
  await press("Notes");
  await eventually(() => expect(shown(dock("Notes"))).toBe(true));
  expect(await back()).toBe(false);
  expect(shown(dock("Notes"))).toBe(true);
});

test("a chapter chosen on a phone closes the sheet over the page it opens", async () => {
  await installWindow(390);
  await openReader();
  await press("Table of contents");
  const sheet = await app.screen.findByRole("dialog", { name: "Table of contents" });
  await app.user.click(await app.within(sheet).findByRole("button", { name: "Foreword" }));
  expect(asked).toEqual([["chapter", "foreword.xhtml"]]);
  await eventually(() => expect(dialogOpen("Table of contents")).toBe(false));
});

test("a phone's bookmark waits in More, and says when it is added", async () => {
  await installWindow(390);
  app.native.answer("commit_events", { appended: 1, applied: 1 });
  await openReader();
  await press("More");
  await press("Bookmark this page");
  expect(await app.screen.findByText("Bookmark added")).toBeDefined();
});

const units = [{ id: "sentence", label: "By sentence" }];
const twoModes: ReadingModeSnapshot = {
  status: "inactive",
  unavailableReason: null,
  requestedActive: false,
  availableModes: [
    { key: "sentence-reader:sentence", label: "Sentence Reader", units, defaultUnitId: "sentence" },
    { key: "focus-reader:line", label: "Focus Reader", units, defaultUnitId: "sentence" },
  ],
  modeKey: "sentence-reader:sentence",
  label: "Sentence Reader",
  unitId: "sentence",
  units,
  progress: null,
  cfiRange: null,
  position: null,
};

test("reading by sentence is turned on and off from the header, in books with text to step through", async () => {
  await installWindow();
  const { show } = await openReader({
    textUnitMode: sentenceMode,
    onToggleTextUnitMode: () => asked.push("toggle mode"),
  });
  await press("Start reading by sentence");
  expect(asked).toEqual(["toggle mode"]);
  await show({ textUnitMode: sentenceMode, textUnitModeActive: true });
  expect(button("Exit reading by sentence").getAttribute("aria-pressed")).toBe("true");
  // A comic or a scanned PDF has no running text.
  await show({ textUnitMode: sentenceMode, fixedLayout: true, modeSnapshot: twoModes });
  expect(app.screen.queryByRole("button", { name: /reading by sentence/ }) === null).toBe(true);
  expect(app.screen.queryByRole("button", { name: "Reading mode" }) === null).toBe(true);
});

test("the reading mode in More is a checked row, beside the choice of mode", async () => {
  await installWindow();
  const readerHeader = { visible: ["core:chat"], overflow: ["core:navigator"] };
  await seedLocalKV({ [MENU_CONFIG_KEY]: JSON.stringify({ readerHeader }) });
  await openReader({
    textUnitMode: sentenceMode,
    textUnitModeActive: true,
    modeSnapshot: twoModes,
    onToggleTextUnitMode: () => asked.push("toggle mode"),
  });
  await press("More");
  expect(button("Reading mode")).toBeDefined();
  const row = app.screen.getByRole("button", { name: "Sentence navigator", pressed: true });
  await app.user.click(row);
  expect(asked).toEqual(["toggle mode"]);
});

test("a jump offers the way back to the page it left, until it is taken or dismissed", async () => {
  await installWindow();
  const cursor = { anchor: "epubcfi(/6/4!/4/2)", location: { current: 298, total: 480 } } as ReadingCursor;
  const { sessionId } = await openReader({ readingCursor: cursor });
  const jump = (cfi: string) =>
    act(async () => {
      await readingRuntime.navigate({ cfi }, undefined, "user");
    });
  const offered = () => app.screen.queryByRole("group", { name: "Return to where you were" }) !== null;
  expect(offered()).toBe(false);
  await jump("epubcfi(/6/8!/4/2)");
  await press("Back to page 298");
  await eventually(() => expect(jumps.at(-1)).toMatchObject({ cfi: "epubcfi(/6/4!/4/2)" }));
  expect(offered()).toBe(false);

  await jump("epubcfi(/6/8!/4/2)");
  const before = jumps.length;
  await press("Stay here");
  expect(offered()).toBe(false);
  expect(jumps).toHaveLength(before);
  expect(readingRuntime.snapshot().sessionId).toBe(sessionId);
});

/** Holds the window's timers of `delay`, to pass at the test's word; every other one runs as it does. */
function holdTimers(delay: number) {
  const { setTimeout: set, clearTimeout: clear } = app.window;
  const held = new Map<number, { left: number; run: () => void }>();
  let next = -1;
  app.window.setTimeout = ((run: () => void, ms?: number, ...args: unknown[]) => {
    if (ms !== delay) return set.call(app.window, run, ms, ...args);
    held.set(next, { left: delay, run });
    return next--;
  }) as typeof set;
  app.window.clearTimeout = ((id?: number) => {
    if (id === undefined || !held.delete(id)) clear.call(app.window, id);
  }) as typeof clear;
  return {
    pass(ms: number) {
      for (const [id, timer] of [...held]) {
        timer.left -= ms;
        if (timer.left > 0) continue;
        held.delete(id);
        timer.run();
      }
    },
    restore() {
      app.window.setTimeout = set;
      app.window.clearTimeout = clear;
    },
  };
}

test("the way back leaves the page by itself, comes back with the controls, and stays under a pointer", async () => {
  await installWindow();
  const cursor = { anchor: "epubcfi(/6/4!/4/2)", location: { current: 298, total: 480 } } as ReadingCursor;
  const { sessionId } = await openReader({ readingCursor: cursor });
  const clock = holdTimers(JUMP_RETURN_SHOWN_MS);
  try {
    const group = () => app.screen.queryByRole("group", { name: "Return to where you were", hidden: true });
    // Faded out it is invisible, so neither a press nor the keyboard finds it.
    const over = () => group() !== null && !group()!.classList.contains("invisible");
    const controls = (shown: boolean) =>
      act(async () => {
        await readingRuntime.setControls(shown, undefined, { sessionId });
      });
    await controls(false);
    await act(async () => {
      await readingRuntime.navigate({ cfi: "epubcfi(/6/8!/4/2)" }, undefined, "user");
    });
    expect(over()).toBe(true);
    await act(async () => clock.pass(JUMP_RETURN_SHOWN_MS - 1));
    expect(over()).toBe(true);
    await act(async () => clock.pass(1));
    expect(over()).toBe(false);

    // Called up again, the controls bring it with them, for as long again.
    await controls(true);
    expect(over()).toBe(true);
    // A pointer resting on it keeps it, however long, and leaving starts the time over.
    await app.user.hover(group()!);
    await act(async () => clock.pass(JUMP_RETURN_SHOWN_MS * 3));
    expect(over()).toBe(true);
    await app.user.unhover(group()!);
    await act(async () => clock.pass(JUMP_RETURN_SHOWN_MS));
    expect(over()).toBe(false);
  } finally {
    clock.restore();
  }
});

test("a book removed from the library takes no new bookmarks, and offers to keep it", async () => {
  await installWindow();
  await openReader({
    bookRemoval: { removedElsewhere: true, keeping: false, failure: null, onKeep: () => asked.push("keep") },
  });
  expect((button("Bookmark this page") as HTMLButtonElement).disabled).toBe(true);
  await app.user.click(button(/Keep/));
  expect(asked).toEqual(["keep"]);
});

test("a phone with its controls at the top shows appearance as a sheet, and closes it", async () => {
  await installWindow(390);
  await seedLocalKV({ [READER_TOOLBAR_PLACEMENT_KEY]: "top" });
  try {
    await openReader();
    // The title band names the chapter there.
    expect(app.screen.getByText("Canto One")).toBeDefined();
    await press("Reading appearance");
    expect(await app.screen.findByRole("dialog", { name: "Reading appearance" })).toBeDefined();
    await app.user.keyboard("{Escape}");
    await eventually(() => expect(dialogOpen("Reading appearance")).toBe(false));
  } finally {
    await seedLocalKV({ [READER_TOOLBAR_PLACEMENT_KEY]: null });
  }
});

/** A plugin with content for the page, registered the way a plugin registers it. */
function pagePlugin(content: Partial<PluginPageContent> = {}) {
  app.native.answer("durable_job_list", []);
  const { context, lifecycle } = buildPluginContext(
    {
      id: "translator",
      name: "Translator",
      version: "1.0.0",
      schemaVersion: 1,
      requires: { contributions: { pageContents: "^1.0.0" } },
      permissions: ["reader:page"],
    },
    "1.0.0",
    [],
  );
  context.contributions.pageContents!.register({
    id: "translation",
    title: "Translation",
    icon: "translate",
    placements: ["below", "beside"],
    provide: async () => ({}),
    ...content,
  });
  lifecycle.promote();
  return {
    stop: () => lifecycle.stop(),
    place: () =>
      pageContentPlacements(book.id, [{ key: "translator:translation", placements: ["below", "beside"] }]).get(
        "translator:translation",
      ),
  };
}
const NO_PAGE_CONTENTS = { "read-aware-page-contents": null };

test("content for the page is turned on from its button, in the place the reader chooses", async () => {
  await installWindow();
  const readerHeader = { visible: ["core:chat", "plugin:translator:page.translation"], overflow: [] };
  await seedLocalKV({ ...NO_PAGE_CONTENTS, [MENU_CONFIG_KEY]: JSON.stringify({ readerHeader }) });
  const plugin = pagePlugin({
    options: ({ book: { title } }) => ({ kind: "markdown", markdown: `Options for ${title}` }),
  });
  try {
    await openReader();
    expect(button("Translation").getAttribute("aria-pressed")).toBe("false");
    await press("Translation");
    const places = app.within(await app.screen.findByRole("group", { name: "Translation" }));
    expect(places.getAllByRole("button").map((item) => item.textContent)).toEqual([
      "Off",
      "Under the text",
      "Side by side",
    ]);
    expect(places.getByRole("button", { pressed: true }).textContent).toBe("Off");
    expect(await app.screen.findByText("Options for Pale Fire")).toBeDefined();
    await app.user.click(places.getByRole("button", { name: "Side by side" }));
    await eventually(() => expect(plugin.place()).toBe("beside"));
    await eventually(() => expect(button("Translation").getAttribute("aria-pressed")).toBe("true"));
    await app.user.click(places.getByRole("button", { name: "Off" }));
    await eventually(() => expect(plugin.place()).toBeUndefined());
  } finally {
    await act(async () => plugin.stop());
  }
  expect(app.screen.queryByRole("button", { name: "Translation" })).toBeNull();
});

test("a book of fixed pages has no text to set content in among", async () => {
  await installWindow();
  await seedLocalKV(NO_PAGE_CONTENTS);
  const plugin = pagePlugin();
  try {
    await openReader({ fixedLayout: true });
    expect(app.screen.queryByRole("button", { name: "Translation" })).toBeNull();
    // It would wait in More, which nothing else is arranged into.
    expect(app.screen.queryByRole("button", { name: "More" })).toBeNull();
  } finally {
    await act(async () => plugin.stop());
  }
});

test("on a phone the page's content is chosen from More", async () => {
  await installWindow(390);
  await seedLocalKV(NO_PAGE_CONTENTS);
  const plugin = pagePlugin();
  try {
    await openReader();
    if (!app.screen.queryByRole("button", { name: "Translation" })) await press("More");
    await app.user.click(await app.screen.findByRole("button", { name: "Translation" }));
    const places = app.within(await app.screen.findByRole("group", { name: "Translation" }));
    await app.user.click(places.getByRole("button", { name: "Under the text" }));
    await eventually(() => expect(plugin.place()).toBe("below"));
  } finally {
    await act(async () => plugin.stop());
  }
});
