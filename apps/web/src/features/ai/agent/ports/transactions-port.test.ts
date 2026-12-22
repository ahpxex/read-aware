/**
 * The agent's transactions as its tools use them: one session per
 * conversation, within what that conversation may change. The store answers
 * over IPC (`atomic-ipc.ts`).
 */
import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import type { AtomicOperation } from "@read-aware/core";
import type { ThreadScope } from "@read-aware/agent";
import { READER_OVERRIDES_KEY } from "@/features/settings/lib/reader-overrides";
import { READER_PREFERENCES_KEY } from "@/features/settings/lib/reader-settings";
import { answerAtomicStore, type AtomicStore } from "@tests/helpers/atomic-ipc";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { createAgentTransactions } from "./transactions-port";

let native: NativeShell;
let store: AtomicStore;
let transactions: ReturnType<typeof createAgentTransactions>;
let silent: { mockRestore(): void };

const globalThread = (threadId: string): ThreadScope => ({ kind: "global", threadId });
const bookThread = (bookId: string): ThreadScope => ({ kind: "book", bookId });
const retitle = (bookId: string, title = "New"): AtomicOperation => ({
  kind: "book.metadata",
  bookId,
  patch: { title },
});
type Target = Extract<AtomicOperation, { kind: "settings" }>["changes"][number]["target"];
const inBook = (bookId: string): AtomicOperation => ({
  kind: "settings",
  changes: [
    { path: "reading.fontSize", value: "large", target: { kind: "book", bookId: "book" } },
    { path: "reading.lineSpacing", value: "relaxed", target: { kind: "book", bookId } },
  ],
});
const fontSize = (target?: Target): AtomicOperation => ({
  kind: "settings",
  changes: [{ path: "reading.fontSize", value: "large", ...(target ? { target } : {}) }],
});

beforeEach(async () => {
  native = installNativeShell().answer("local_device_get", {
    deviceId: "device-test",
    lastHlcWallMs: null,
    lastHlcCounter: null,
  });
  store = answerAtomicStore(native);
  store.addBook("book", { title: "Old" });
  store.addBook("other", { title: "Other" });
  await seedLocalKV({ [READER_PREFERENCES_KEY]: null, [READER_OVERRIDES_KEY]: null });
  transactions = createAgentTransactions();
  silent = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  silent.mockRestore();
  native.restore();
});

test("the library conversation changes any book; the write, its receipt and its undo carry that conversation's name", async () => {
  const session = transactions(globalThread("shelf"));
  const preview = await session.preview([retitle("book"), retitle("other")]);
  await session.commit(preview.id);
  expect(store.commits[0]!.journal.owner).toBe("agent:global:shelf");
  expect([store.books.get("book")!.title, store.books.get("other")!.title]).toEqual(["New", "New"]);

  // Another conversation neither sees the receipt nor undoes it.
  const elsewhere = transactions(globalThread("elsewhere"));
  expect(await elsewhere.receipt(preview.id)).toBeNull();
  await expect(elsewhere.previewUndo(preview.id)).rejects.toMatchObject({ code: "transaction/receipt-missing" });

  const undo = await session.previewUndo(preview.id);
  expect(undo.undoOf).toBe(preview.id);
  await session.commit(undo.id);
  expect([store.books.get("book")!.title, store.books.get("other")!.title]).toEqual(["Old", "Other"]);
});

test("a book's conversation changes that book and its own settings, and nothing else", async () => {
  const session = transactions(bookThread("book"));
  const outside = { code: "plugin/object-access-denied" };
  for (const operations of [
    [retitle("other")],
    [retitle("book"), retitle("other")],
    [fontSize()],
    [fontSize({ kind: "global" })],
    [fontSize({ kind: "all-books" })],
    [fontSize({ kind: "book", bookId: "other" })],
    [inBook("other")],
  ])
    await expect(session.preview(operations)).rejects.toMatchObject(outside);
  expect(store.commits).toEqual([]);

  const preview = await session.preview([retitle("book"), fontSize({ kind: "book", bookId: "book" })]);
  await session.commit(preview.id);
  expect(store.commits).toHaveLength(1);
  expect(store.commits[0]!.journal.owner).toBe("agent:book:book");
  expect(store.books.get("book")!.title).toBe("New");

  // The library conversation is held to no book.
  const shelf = transactions(globalThread("shelf"));
  expect((await shelf.preview([fontSize({ kind: "book", bookId: "other" })])).operations).toHaveLength(1);
});

test("no conversation reaches a plugin's private documents", async () => {
  const document = { collection: "cards", id: "card" };
  for (const scope of [globalThread("shelf"), bookThread("book")])
    for (const operation of [
      { kind: "document.put", ...document, bookId: null, data: {} },
      { kind: "document.delete", ...document },
      { kind: "document.check", ...document, expectedRevision: null },
    ] as AtomicOperation[])
      await expect(transactions(scope).preview([operation])).rejects.toMatchObject({
        code: "plugin/permission-denied",
      });
  expect(native.callsTo("plugin_docs_get")).toEqual([]);
});

test("an aborted call is refused before anything is read", async () => {
  await expect(
    transactions(globalThread("shelf")).preview([retitle("book")], AbortSignal.abort()),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(native.callsTo("library_get_book")).toEqual([]);
});

test("a conversation holds sixteen previews; committing or outliving one makes room", async () => {
  jest.useFakeTimers({ now: 1_800_000_000_000 });
  const session = transactions(globalThread("shelf"));
  const first = await session.preview([retitle("book", "0")]);
  for (let n = 1; n < 16; n++) await session.preview([retitle("book", String(n))]);
  const full = { code: "transaction/quota-exceeded" };
  await expect(session.preview([retitle("book", "16")])).rejects.toMatchObject(full);
  // Every conversation has its own sixteen.
  await transactions(globalThread("elsewhere")).preview([retitle("book")]);

  await session.commit(first.id);
  await session.preview([retitle("book", "17")]);
  await expect(session.preview([retitle("book", "18")])).rejects.toMatchObject(full);
  jest.advanceTimersByTime(300_000);
  await session.preview([retitle("book", "19")]);
});

test("sixty-four conversations keep their previews; one more retires the one used longest ago", async () => {
  const previews = new Map<number, string>();
  for (let n = 0; n < 64; n++)
    previews.set(n, (await transactions(globalThread(`t${n}`)).preview([retitle("book", String(n))])).id);
  const oldest = transactions(globalThread("t1"));
  for (let n = 2; n < 64; n++) transactions(globalThread(`t${n}`));
  // Using the first conversation again keeps it over the second.
  expect(await transactions(globalThread("t0")).inspectPreview(previews.get(0)!)).not.toBeNull();
  transactions(globalThread("t64"));
  expect(await transactions(globalThread("t0")).inspectPreview(previews.get(0)!)).not.toBeNull();
  expect(await transactions(globalThread("t2")).inspectPreview(previews.get(2)!)).not.toBeNull();
  // Whoever still holds the retired one cannot write with it either.
  for (const session of [oldest, transactions(globalThread("t1"))])
    await expect(session.commit(previews.get(1)!)).rejects.toMatchObject({ code: "transaction/preview-expired" });
  expect(store.commits).toEqual([]);
});
