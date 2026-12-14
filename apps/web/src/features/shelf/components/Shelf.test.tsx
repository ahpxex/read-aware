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
const { getDefaultStore } = await import("jotai");
const { BOOK_DRAG_TYPE } = await import("../lib/book-drag");
const { draggedBookIdsAtom } = await import("../state/book-drag");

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

/** Dispatches a book drag event as the browser would, its payload readable as on drop. */
function dragEvent(target: Element, type: string, ids: string[]) {
  const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      types: [BOOK_DRAG_TYPE],
      dropEffect: "none",
      getData: (format: string) => (format === BOOK_DRAG_TYPE ? JSON.stringify(ids) : ""),
    },
  });
  target.dispatchEvent(event);
  return event;
}

for (const layout of ["grid", "list"] as const) {
  test(`a ${layout} book takes a drag of other books, and refuses one that carries it`, async () => {
    const books = [book(1), book(2), book(3)];
    const sections = [
      { key: "all", title: null, entries: books.map((item) => ({ kind: "book" as const, book: item })) },
    ] as never;
    const drops: string[][] = [];
    const onDropBooksOnBook = (memberIds: string[]) => drops.push(memberIds);
    const container = dom.window.document.getElementById("root")!;
    let root!: Root;
    await act(async () => {
      root = createRoot(container);
      root.render(
        createElement(Shelf, { sections, layout, getDragIds: (item: LibraryBook) => [item.id], onDropBooksOnBook }),
      );
    });
    // The card element carrying the drop handlers: the draggable button's parent.
    const card = (index: number) => container.querySelectorAll("[draggable='true']")[index]!.parentElement!;
    const highlighted = (index: number) =>
      [card(index), ...card(index).querySelectorAll("*")].some((element) => element.classList.contains("ring-fg"));
    const store = getDefaultStore();
    try {
      // Book 1 is dragged; it passes over itself first, as a drag always starts.
      store.set(draggedBookIdsAtom, ["book-1"]);
      let event!: Event;
      await act(async () => {
        event = dragEvent(card(0), "dragenter", ["book-1"]);
      });
      expect(event.defaultPrevented).toBe(false);
      expect(highlighted(0)).toBe(false);

      // Over book 2 it is taken: highlighted, and crossing a child nets out.
      await act(async () => {
        event = dragEvent(card(1), "dragenter", ["book-1"]);
      });
      expect(event.defaultPrevented).toBe(true);
      expect(highlighted(1)).toBe(true);
      const child = card(1).querySelector("button")!;
      await act(async () => {
        dragEvent(child, "dragenter", ["book-1"]);
        dragEvent(card(1), "dragleave", ["book-1"]);
      });
      expect(highlighted(1)).toBe(true);

      await act(async () => {
        dragEvent(child, "drop", ["book-1"]);
      });
      expect(drops).toEqual([["book-2", "book-1"]]);
      expect(highlighted(1)).toBe(false);

      // A selection that includes book 3 is refused by book 3, even on drop.
      store.set(draggedBookIdsAtom, ["book-1", "book-3"]);
      await act(async () => {
        dragEvent(card(2), "dragenter", ["book-1", "book-3"]);
        dragEvent(card(2), "drop", ["book-1", "book-3"]);
      });
      expect(highlighted(2)).toBe(false);
      expect(drops).toHaveLength(1);
    } finally {
      store.set(draggedBookIdsAtom, null);
      await act(async () => root.unmount());
    }
  });
}

for (const layout of ["grid", "list"] as const) {
  test(`a ${layout} book's action menu collects it or starts selecting with it`, async () => {
    const books = [book(1), book(2)];
    const sections = [
      { key: "all", title: null, entries: books.map((item) => ({ kind: "book" as const, book: item })) },
    ] as never;
    const collected: string[] = [];
    const selected: string[] = [];
    const container = dom.window.document.getElementById("root")!;
    let root!: Root;
    await act(async () => {
      root = createRoot(container);
      root.render(
        createElement(Shelf, {
          sections,
          layout,
          getDragIds: (item: LibraryBook) => [item.id],
          onAddToCollection: (item: LibraryBook) => collected.push(item.id),
          onStartSelection: (item: LibraryBook) => selected.push(item.id),
        }),
      );
    });
    // The book's own button (cover or row), the one that carries its drag.
    const card = (index: number) => container.querySelectorAll("[draggable='true']")[index]!;
    const item = (label: string) =>
      [...container.querySelectorAll("[role='menuitem']")].find((element) => element.textContent?.trim() === label) as
        | HTMLElement
        | undefined;
    try {
      // A right click (a long press on touch) opens the book's menu.
      await act(async () => {
        card(1).dispatchEvent(new dom.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      });
      expect(item("Add to collection…")).toBeDefined();
      await act(async () => item("Add to collection…")!.click());
      expect(collected).toEqual(["book-2"]);

      await act(async () => {
        card(0).dispatchEvent(new dom.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      });
      await act(async () => item("Select")!.click());
      expect(selected).toEqual(["book-1"]);
      // Choosing closes the menu.
      expect(item("Select")).toBeUndefined();
    } finally {
      await act(async () => root.unmount());
    }
  });
}
