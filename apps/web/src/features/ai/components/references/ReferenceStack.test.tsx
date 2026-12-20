import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createStore, Provider } from "jotai";
import { initI18n } from "@/i18n";
import { libraryBooksAtom, libraryReadyAtom } from "@/features/library/state/library-store";
import type { LibraryBook } from "@/features/library/lib/library-types";
import type { ChatReferencePart } from "@/features/ai/lib/chat-types";
import { ReferenceStack } from "./ReferenceStack";

const shelfBook = (progressPercent: number) =>
  ({
    id: "b1",
    title: "Refactoring",
    author: "Martin Fowler",
    format: "epub",
    coverUrl: null,
    progressPercent,
  }) as LibraryBook;

// A book card follows the live shelf: the progress the reader made since the
// reply, and the saved snapshot once the book has left the shelf.
test("a book card shows the shelf's current progress, and its snapshot after the book leaves the shelf", async () => {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "http://localhost" });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  await initI18n("en");
  const store = createStore();
  store.set(libraryBooksAtom, [shelfBook(40)]);
  store.set(libraryReadyAtom, true);
  const part: ChatReferencePart = {
    type: "reference",
    id: "present-1",
    reference: { kind: "books", books: [{ bookId: "b1", title: "Refactoring (snapshot)", author: "M. Fowler" }] },
  };
  const root = createRoot(dom.window.document.getElementById("root")!);
  const card = () => dom.window.document.getElementById("root")!.textContent ?? "";
  try {
    await act(async () => {
      root.render(
        <Provider store={store}>
          <ReferenceStack part={part} />
        </Provider>,
      );
    });
    expect(card()).toContain("Refactoring");
    expect(card()).toContain("40%");

    // The reader advances in the book: the card that is already on screen follows.
    await act(async () => store.set(libraryBooksAtom, [shelfBook(65)]));
    expect(card()).toContain("65%");
    expect(card()).not.toContain("40%");

    // The book leaves the shelf: the card falls back to the reply's snapshot.
    await act(async () => store.set(libraryBooksAtom, []));
    expect(card()).toContain("Refactoring (snapshot)");
    expect(card()).toContain("M. Fowler");
    expect(card()).toContain("No longer on the shelf");
    expect(card()).not.toContain("65%");
    expect(dom.window.document.querySelector("button")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    dom.window.close();
  }
});
