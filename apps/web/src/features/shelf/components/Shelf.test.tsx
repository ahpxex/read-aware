import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { initI18n } from "../../../i18n";
import type { LibraryBook, ShelfSection } from "../../library/lib/library-types";
import * as longPress from "../hooks/useLongPress";

// Every cover calls this hook once per render: counting its calls counts the
// covers rendered. It still does its work, for any test that shares the module.
const realUseLongPress = longPress.useLongPress;
let coverRenders = 0;
void mock.module("../hooks/useLongPress", () => ({
  ...longPress,
  useLongPress: (...args: Parameters<typeof realUseLongPress>) => {
    coverRenders++;
    return realUseLongPress(...args);
  },
}));
const { Shelf } = await import("./Shelf");

const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  IS_REACT_ACT_ENVIRONMENT: true,
};
const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);

beforeAll(async () => {
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  Object.defineProperty(dom.window, "matchMedia", { value: () => ({ matches: false, addEventListener() {} }) });
  await initI18n("en");
});
afterAll(() => {
  for (const [key, descriptor] of saved)
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  dom.window.close();
});

const book = (index: number, patch: Partial<LibraryBook> = {}): LibraryBook =>
  ({
    id: `book-${index}`,
    title: `Book ${index}`,
    author: "Author",
    format: "epub",
    fileName: `book-${index}.epub`,
    coverUrl: null,
    progressPercent: 0,
    addedAt: 0,
    lastOpenedAt: null,
    starred: false,
    ...patch,
  }) as LibraryBook;

test("opening a book renders only its own cover again", async () => {
  const books = Array.from({ length: 12 }, (_, index) => book(index));
  const sectionsOf = (list: LibraryBook[]): ShelfSection[] =>
    [{ key: "all", title: null, entries: list.map((item) => ({ kind: "book" as const, book: item })) }] as never;
  // The handlers a shelf gets are stable across its renders (useCallback upstream).
  const onSelect = () => {};
  const onRemove = () => {};
  const onToggleStar = () => {};
  const onUpdateMetadata = () => {};
  const onToggleSelect = () => {};
  const getDragIds = (item: LibraryBook) => [item.id];
  const render = (list: LibraryBook[], openingBookId: string | null) =>
    createElement(Shelf, {
      sections: sectionsOf(list),
      layout: "grid",
      openingBookId,
      onSelect,
      onRemove,
      onToggleStar,
      onUpdateMetadata,
      onToggleSelect,
      getDragIds,
    });
  let root!: Root;
  await act(async () => {
    root = createRoot(dom.window.document.getElementById("root")!);
    root.render(render(books, null));
  });
  try {
    expect(coverRenders).toBeGreaterThanOrEqual(books.length);

    // The click marks the book as opening.
    coverRenders = 0;
    await act(async () => root.render(render(books, "book-3")));
    expect(coverRenders).toBe(1);

    // Its record comes back with the time it was opened; the others are the same objects.
    coverRenders = 0;
    const opened = books.map((item) =>
      item.id === "book-3" ? { ...item, lastOpenedAt: "2026-11-24T00:00:00.000Z" } : item,
    );
    await act(async () => root.render(render(opened, "book-3")));
    expect(coverRenders).toBe(1);

    // Nothing changed at all: nothing renders.
    coverRenders = 0;
    await act(async () => root.render(render(opened, "book-3")));
    expect(coverRenders).toBe(0);
  } finally {
    await act(async () => root.unmount());
  }
});
