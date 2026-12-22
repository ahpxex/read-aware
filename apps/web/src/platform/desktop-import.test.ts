/**
 * The one-time move of what early desktop builds kept in the webview into the
 * store. The webview's own storage is a jsdom `localStorage` and an IndexedDB
 * that holds the databases a test gives it; the native side answers IPC. What
 * must hold: everything arrives, the key leaves the clear, and the move counts
 * as done only when all of it was written. (`backup-migrations.test.ts` covers
 * how it takes turns with a backup.)
 */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { JSDOM } from "jsdom";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import {
  dropImportedAIKeyCopy,
  importDesktopDataIntoSqlite,
  importKvConversationsIntoSqlite,
  importWebviewMemoriesIntoSqlite,
} from "./desktop-import";

const FLAG = "read-aware-migrated-v1";
const AI_CONFIG = "read-aware-ai-config";
const at = "2026-05-01T08:00:00.000Z";

let native: NativeShell;
let window: JSDOM["window"];
let warn: ReturnType<typeof spyOn>;
/** The webview's databases: each one's stores and their rows. */
let databases: Record<string, Record<string, unknown[]>>;
let opened: string[];
let closed: string[];
let saved: Array<[string, PropertyDescriptor | undefined]>;

const later = (request: { onsuccess?: () => void }) => queueMicrotask(() => request.onsuccess?.());
/** Just enough of IndexedDB to read whole stores back, as the import does. */
const webviewDatabases = () => ({
  databases: async () => Object.keys(databases).map((name) => ({ name, version: 1 })),
  open(name: string) {
    opened.push(name);
    const request = {
      onsuccess: undefined as (() => void) | undefined,
      result: {
        close: () => void closed.push(name),
        transaction(store: string) {
          const rows = databases[name]?.[store];
          // As the browser does for a store the database never had.
          if (!rows) throw new DOMException("No objectStore with that name", "NotFoundError");
          return {
            objectStore: () => ({
              getAll() {
                const read = { onsuccess: undefined as (() => void) | undefined, result: structuredClone(rows) };
                later(read);
                return read;
              },
            }),
          };
        },
      },
    };
    later(request);
    return request;
  },
});

beforeEach(() => {
  native = installNativeShell();
  for (const command of [
    "set_kv",
    "secret_set",
    "library_put_collection",
    "library_put_book",
    "annotation_put",
    "ai_chat_replace",
    "memory_put",
  ])
    native.answer(command, null);
  native.answer("put_blob", { sha256: "0".repeat(64), byteSize: 1 });
  databases = {};
  opened = [];
  closed = [];
  window = new JSDOM("", { url: "http://localhost/" }).window;
  const globals = { localStorage: window.localStorage, indexedDB: webviewDatabases() };
  saved = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  for (const [name, value] of Object.entries(globals))
    Object.defineProperty(globalThis, name, { configurable: true, value });
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  window.close();
  native.restore();
});

/** What was written to the settings table, in order. */
const kv = () =>
  (native.callsTo("set_kv") as Array<{ key: string; value: string }>).map(({ key, value }) => [key, value]);

const book = {
  id: "book",
  title: "Refactoring",
  author: "Martin Fowler",
  format: "epub",
  fileName: "refactoring.epub",
  fileSize: 4,
  createdAt: at,
  updatedAt: at,
  progressPercent: 12,
  readingStatus: "reading",
};
const collection = { id: "shelf", name: "Work", createdAt: at };
const highlight = { id: "h", bookId: "book", type: "highlight", text: "kept", createdAt: at, updatedAt: at };

test("settings, books with their files, collections and marks all arrive, and then the move is marked done", async () => {
  localStorage.setItem("read-aware-theme", "dark");
  localStorage.setItem("read-aware-reader", '{"font":"serif"}');
  localStorage.setItem("someone-elses", "not ours");
  databases = {
    "read-aware-library": {
      collections: [collection],
      books: [book],
      files: [
        { bookId: "book", blob: new Blob([new Uint8Array([1, 2, 3, 4])]) },
        // A row without its book or its bytes has nothing to keep.
        { blob: new Blob(["orphan"]) },
        { bookId: "empty" },
      ],
    },
    "read-aware-annotations": {
      annotations: [
        highlight,
        { ...highlight, id: "n", type: "note", content: "why" },
        { ...highlight, id: "c", type: "ai-chat" },
      ],
    },
  };
  await importDesktopDataIntoSqlite();
  expect(kv()).toEqual([
    ["read-aware-theme", "dark"],
    ["read-aware-reader", '{"font":"serif"}'],
    [FLAG, "1"],
  ]);
  expect(native.callsTo("library_put_collection")).toEqual([{ collection }]);
  expect(native.callsTo("library_put_book")).toEqual([{ book }]);
  const [file, ...more] = native.calls.filter((call) => call.command === "put_blob");
  expect(more).toEqual([]);
  expect([...(file!.args as Uint8Array)]).toEqual([1, 2, 3, 4]);
  expect(Object.values(file!.headers!)).toContain("bookfile:book");
  // Only highlights and notes are marks; an early chat row is not one.
  expect(
    (native.callsTo("annotation_put") as Array<{ annotation: { id: string } }>).map((call) => call.annotation.id),
  ).toEqual(["h", "n"]);
  expect(native.calls.at(-1)).toMatchObject({ command: "set_kv", args: { key: FLAG } });
  expect(closed.sort()).toEqual(opened.sort());
});

test("a first install has nothing to move: no database is made, and the move is marked done", async () => {
  await importDesktopDataIntoSqlite();
  await importWebviewMemoriesIntoSqlite();
  expect(kv()).toEqual([[FLAG, "1"]]);
  expect(opened).toEqual([]);
});

test("a database without one of its stores still gives up the others", async () => {
  databases = { "read-aware-library": { books: [book] } };
  await importDesktopDataIntoSqlite();
  expect(native.callsTo("library_put_book")).toHaveLength(1);
  expect(kv()).toEqual([[FLAG, "1"]]);
});

test("the saved AI key goes to the secret store, and no copy of it stays readable in the webview", async () => {
  const key = "sk-synthetic-Zq7v";
  localStorage.setItem(AI_CONFIG, JSON.stringify({ provider: "openai", model: "gpt", apiKey: key }));
  localStorage.setItem("read-aware-ai-key", key);
  await importDesktopDataIntoSqlite();
  expect(native.callsTo("secret_set")).toEqual([{ key: "ai-api-key", value: key }]);
  expect(kv()).toEqual([
    [AI_CONFIG, JSON.stringify({ provider: "openai", model: "gpt" })],
    [FLAG, "1"],
  ]);
  const left = Array.from({ length: localStorage.length }, (_, n) => localStorage.getItem(localStorage.key(n)!));
  expect(left.filter((value) => value!.includes(key))).toEqual([]);
});

test("a copy of the key that an earlier import left behind goes, and the settings beside it stay", () => {
  window.localStorage.setItem(AI_CONFIG, JSON.stringify({ provider: "openai", apiKey: "sk-left-behind" }));
  dropImportedAIKeyCopy();
  expect(JSON.parse(window.localStorage.getItem(AI_CONFIG)!)).toEqual({ provider: "openai" });

  for (const untouched of ['{"provider":"openai"}', "not json", "null"]) {
    window.localStorage.setItem(AI_CONFIG, untouched);
    dropImportedAIKeyCopy();
    expect(window.localStorage.getItem(AI_CONFIG)).toBe(untouched);
  }
});

test("a key kept on its own is never written to the settings table; the secret store takes it at launch", async () => {
  localStorage.setItem("read-aware-ai-key", "sk-synthetic");
  localStorage.setItem(FLAG, "0");
  await importDesktopDataIntoSqlite();
  expect(kv()).toEqual([[FLAG, "1"]]);
  expect(localStorage.getItem("read-aware-ai-key")).toBe("sk-synthetic");
});

test("a key the secret store refuses stays where it is, the move stays open, and the next launch completes it", async () => {
  const config = JSON.stringify({ provider: "openai", apiKey: "sk-synthetic" });
  localStorage.setItem(AI_CONFIG, config);
  localStorage.setItem("read-aware-ai-key", "sk-synthetic");
  native.fail("secret_set", "db/locked", "busy");
  await expect(importDesktopDataIntoSqlite()).rejects.toMatchObject({ code: "db/locked" });
  expect(localStorage.getItem(AI_CONFIG)).toBe(config);
  expect(localStorage.getItem("read-aware-ai-key")).toBe("sk-synthetic");
  expect(kv().map(([key]) => key)).not.toContain(FLAG);

  native.answer("secret_set", null);
  await importDesktopDataIntoSqlite();
  expect(native.callsTo("secret_set").at(-1)).toEqual({ key: "ai-api-key", value: "sk-synthetic" });
  expect(kv().at(-1)).toEqual([FLAG, "1"]);
});

test("connection settings without a key move without one, and unreadable ones are left out with a word in the log", async () => {
  localStorage.setItem(AI_CONFIG, JSON.stringify({ provider: "openai", apiKey: "" }));
  await importDesktopDataIntoSqlite();
  expect(kv()[0]).toEqual([AI_CONFIG, JSON.stringify({ provider: "openai" })]);
  for (const damaged of ["{", "null", "[]", '"text"']) {
    const before = kv().length;
    warn.mockClear();
    localStorage.setItem(AI_CONFIG, damaged);
    await importDesktopDataIntoSqlite();
    expect(
      kv()
        .slice(before)
        .map(([key]) => key),
    ).toEqual([FLAG]);
    expect(warn).toHaveBeenCalledTimes(1);
  }
  expect(native.callsTo("secret_set")).toEqual([]);
});

test("a write the store refuses anywhere leaves the move open and closes the database", async () => {
  databases = {
    "read-aware-library": { collections: [collection], books: [book], files: [] },
    "read-aware-annotations": { annotations: [highlight] },
    "read-aware-memories": { memories: [{ id: "m" }] },
  };
  for (const command of ["library_put_collection", "library_put_book", "annotation_put"]) {
    native.fail(command, "db/error", "disk full");
    await expect(importDesktopDataIntoSqlite()).rejects.toMatchObject({ code: "db/error" });
    native.answer(command, null);
  }
  expect(kv()).toEqual([]);
  expect(closed.sort()).toEqual(opened.sort());
  await importDesktopDataIntoSqlite();
  expect(kv()).toEqual([[FLAG, "1"]]);
});

test("what the reader's memories held moves over row by row", async () => {
  const memory = {
    id: "m",
    scope: "global",
    kind: "preference",
    content: "Prefers short answers",
    importance: 0.5,
    evidenceCount: 1,
    createdAt: at,
    updatedAt: at,
  };
  databases = { "read-aware-memories": { memories: [memory, { ...memory, id: "m2" }] } };
  await importWebviewMemoriesIntoSqlite();
  expect(native.callsTo("memory_put")).toEqual([{ memory }, { memory: { ...memory, id: "m2" } }]);
  expect(closed).toEqual(["read-aware-memories"]);

  native.fail("memory_put", "db/error", "disk full");
  await expect(importWebviewMemoriesIntoSqlite()).rejects.toMatchObject({ code: "db/error" });
  expect(closed).toHaveLength(2);
});

test("saved conversations keep their messages' order, identity, attachments and parts", async () => {
  const parts = [{ type: "text", text: "Hello" }];
  const attachments = [{ kind: "quote", text: "a line" }];
  await importKvConversationsIntoSqlite(
    JSON.stringify({
      thread: [
        { id: "first", role: "user", content: "Hi", createdAt: at, attachments },
        { role: "assistant", content: "Hello", createdAt: at, parts },
        // The oldest rows carried only their text.
        { content: "…" },
      ],
      empty: [],
      damaged: "not messages",
    }),
  );
  expect(native.callsTo("ai_chat_replace")).toEqual([
    {
      conversationId: "thread",
      messages: [
        {
          id: "first",
          conversationId: "thread",
          role: "user",
          seq: 0,
          content: "Hi",
          createdAt: at,
          attachmentsJson: JSON.stringify(attachments),
          partsJson: undefined,
        },
        {
          id: "imported-thread-1",
          conversationId: "thread",
          role: "assistant",
          seq: 1,
          content: "Hello",
          createdAt: at,
          attachmentsJson: undefined,
          partsJson: JSON.stringify(parts),
        },
        {
          id: "imported-thread-2",
          conversationId: "thread",
          role: "user",
          seq: 2,
          content: "…",
          createdAt: "1970-01-01T00:00:00.000Z",
          attachmentsJson: undefined,
          partsJson: undefined,
        },
      ],
    },
    { conversationId: "empty", messages: [] },
  ]);
});

test("conversations that cannot be read are refused, so their source is not deleted", async () => {
  await expect(importKvConversationsIntoSqlite('{"thread": [{"id"')).rejects.toThrow("not valid JSON");
  // A value that holds no conversations has nothing to move.
  await importKvConversationsIntoSqlite("null");
  await importKvConversationsIntoSqlite("3");
  expect(native.callsTo("ai_chat_replace")).toEqual([]);
});
