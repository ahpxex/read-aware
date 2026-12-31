import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { BookSummary } from "@read-aware/core";
import { installNativeShell } from "@tests/helpers/native-shell";
import { buildPluginContext } from "./plugin-context";
import * as domain from "@/domain";
import { bindVirtualBook, findVirtualBookId, getVirtualBookBinding } from "../lib/virtual-books";

// A plugin's addVirtualBook (the RSS feed subscribing again, say) must notice
// when its stored binding points at a book that is no longer in the library
// (deleted before binding cleanup existed, or through an untracked path) and
// create a fresh book instead of retitling a record that does not exist.

const PLUGIN_ID = "virtual-binding-proof";
const binding = { pluginId: PLUGIN_ID, providerId: "feed", key: "https://example.com/feed.xml" };

const values = new Map<string, string>();
let previousStorage: PropertyDescriptor | undefined;
beforeEach(() => {
  previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  values.clear();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  });
});
afterEach(() => {
  if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

function virtualBook(id: string, title: string): BookSummary {
  return {
    id,
    title,
    format: "virtual",
    starred: false,
    collectionId: null,
    addedAt: "2026-07-21T00:00:00Z",
    updatedAt: "2026-07-21T00:00:00Z",
  };
}

/** A plugin actor over a library whose records are `books`; add/retitle are recorded. */
function pluginOver(books: Map<string, BookSummary>) {
  const added: string[] = [];
  const retitled: string[] = [];
  const original = domain.createActorDomainView;
  const spy = spyOn(domain, "createActorDomainView").mockImplementation((...args) => {
    const view = original(...args);
    if (view.library?.commands) {
      view.library.queries.books.get = async (id) => books.get(id) ?? null;
      view.library.commands.books.updateVirtualBookTitle = async (id, title) => {
        const book = books.get(id);
        if (!book) throw new Error(`retitled a book that does not exist: ${id}`);
        retitled.push(id);
        books.set(id, { ...book, title });
      };
      view.library.commands.books.addVirtualBook = async (input) => {
        // Native creation refuses a binding that is still registered to another book.
        if (findVirtualBookId(input.binding)) throw new Error("binding is still registered");
        const book = virtualBook(`virtual-${added.length + 1}`, input.title);
        added.push(book.id);
        books.set(book.id, book);
        bindVirtualBook(book.id, input.binding);
        return book;
      };
    }
    return view;
  });
  const actor = buildPluginContext(
    {
      id: PLUGIN_ID,
      name: "Virtual binding proof",
      version: "1.0.0",
      schemaVersion: 1,
      requires: {},
      permissions: ["library:read", "library:write"],
    },
    "1.0.0",
    [],
  );
  actor.lifecycle.promote();
  return {
    added,
    retitled,
    add: (title: string) =>
      actor.context.domains.library!.commands!.books.addVirtualBook({
        providerId: binding.providerId,
        key: binding.key,
        title,
      }),
    bind: (bookId: string) =>
      actor.context.domains.library!.commands!.books.bindVirtualBook({
        providerId: binding.providerId,
        key: binding.key,
        bookId,
      }),
    async dispose() {
      spy.mockRestore();
      actor.lifecycle.stop();
      await actor.lifecycle.drainCleanups();
    },
  };
}

test("a binding to a book that is gone gets a new virtual book and the binding moves to it", async () => {
  bindVirtualBook("deleted-book", binding);
  const books = new Map<string, BookSummary>();
  const plugin = pluginOver(books);
  try {
    const book = await plugin.add("Example feed");
    expect(plugin.retitled).toEqual([]);
    expect(plugin.added).toEqual([book.id]);
    expect(book).toMatchObject({ id: "virtual-1", title: "Example feed", format: "virtual" });
    expect(getVirtualBookBinding("deleted-book")).toBeNull();
    expect(findVirtualBookId(binding)).toBe(book.id);
  } finally {
    await plugin.dispose();
  }
});

test("a binding to a live virtual book retitles that book instead of adding another", async () => {
  bindVirtualBook("live-book", binding);
  const books = new Map([["live-book", virtualBook("live-book", "Old title")]]);
  const plugin = pluginOver(books);
  try {
    const book = await plugin.add("New title");
    expect(plugin.added).toEqual([]);
    expect(plugin.retitled).toEqual(["live-book"]);
    expect(book).toMatchObject({ id: "live-book", title: "New title" });
    expect(findVirtualBookId(binding)).toBe("live-book");
  } finally {
    await plugin.dispose();
  }
});

test("a title the book already has is not written again", async () => {
  bindVirtualBook("live-book", binding);
  const plugin = pluginOver(new Map([["live-book", virtualBook("live-book", "Same title")]]));
  try {
    await plugin.add("Same title");
    expect(plugin.retitled).toEqual([]);
  } finally {
    await plugin.dispose();
  }
});

test("a book another device made is bound here, unless the source has a live book already or there is no such book", async () => {
  const native = installNativeShell()
    .answer("durable_job_list", [])
    .answer("set_kv", null)
    .answer("virtual_book_bind", (args: { bookId: string }) => {
      if (args.bookId === "synced-book") return null;
      throw { code: "library/book-not-found", message: "No virtual book of this plugin has that id" };
    });
  const books = new Map([["synced-book", virtualBook("synced-book", "Example feed")]]);
  const plugin = pluginOver(books);
  try {
    expect(await plugin.bind("not-here-yet")).toEqual({ bookId: null });
    expect(findVirtualBookId(binding)).toBeNull();
    expect(await plugin.bind("synced-book")).toEqual({ bookId: "synced-book" });
    expect(native.callsTo("virtual_book_bind").at(-1)).toMatchObject({ bookId: "synced-book", binding });
    expect(findVirtualBookId(binding)).toBe("synced-book");
    // Asked about another one, it answers with the book the source has.
    expect(await plugin.bind("second-book")).toEqual({ bookId: "synced-book" });
    expect(plugin.added).toEqual([]);
  } finally {
    await plugin.dispose();
    native.restore();
  }
});
