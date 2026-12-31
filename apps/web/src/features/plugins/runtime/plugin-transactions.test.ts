/**
 * `services.transactions` as a plugin calls it: the plugin's own context, its
 * grants, the settings catalog, the domain events and the local settings
 * mirror are the real ones; the store answers over IPC (`atomic-ipc.ts`).
 */
import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { getDefaultStore } from "jotai";
import type { AtomicOperation, SettingsAccessPolicy } from "@read-aware/core";
import type { PluginBookAccess } from "@read-aware/plugin-types";
import { createSettingsDomain } from "@/domain/settings/domain";
import { broadcastDomainEvents, onDomainEventBroadcast } from "@/platform/domain-events";
import { APP_SETTINGS_KEY as THEME } from "@/features/settings/lib/app-settings";
import { readingRuntime } from "@/domain/reading-runtime";
import { localKV } from "@/platform/local-store";
import { answerAtomicStore, type AtomicStore } from "@tests/helpers/atomic-ipc";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { installedPluginsAtom } from "../state/installed-plugins";
import { buildPluginContext } from "./plugin-context";

const id = "editor";

let native: NativeShell;
let store: AtomicStore;
let stops: Array<() => Promise<unknown>>;
let heard: Array<{ type: string; payload: unknown }>;
let silent: Array<{ mockRestore(): void }>;

beforeEach(async () => {
  native = installNativeShell()
    .answer("local_device_get", { deviceId: "device-test", lastHlcWallMs: null, lastHlcCounter: null })
    .answer("durable_job_list", []);
  store = answerAtomicStore(native);
  store.addBook("book", { title: "Old title", author: "Old author" });
  store.addBook("other");
  await seedLocalKV({ [THEME]: null });
  stops = [];
  heard = [];
  silent = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {})];
  const off = onDomainEventBroadcast((event) => void heard.push({ type: event.type, payload: event.payload }));
  stops.push(async () => off());
});

afterEach(async () => {
  for (const stop of stops.reverse()) await stop();
  jest.useRealTimers();
  for (const spy of silent) spy.mockRestore();
  native.restore();
});

type Grants = { permissions?: string[]; settingsAccess?: SettingsAccessPolicy; books?: PluginBookAccess; id?: string };
function plugin(grants: Grants = {}) {
  const runtime = buildPluginContext(
    {
      id: grants.id ?? id,
      name: "Editor",
      version: "1",
      schemaVersion: 1,
      requires: {},
      permissions: (grants.permissions ?? ["library:write"]) as never,
      settingsAccess: grants.settingsAccess ?? { discover: ["appearance.theme"], write: ["appearance.theme"] },
    },
    "1",
    [],
    grants.books ?? { mode: "all" },
  );
  runtime.lifecycle.promote();
  const stop = async () => {
    runtime.lifecycle.stop();
    await runtime.lifecycle.drainCleanups();
  };
  stops.push(stop);
  return { context: runtime.context, transactions: runtime.context.services.transactions, stop };
}

const retitle = (bookId = "book", title = "New title"): AtomicOperation => ({
  kind: "book.metadata",
  bookId,
  patch: { title },
});
const theme = (value: string): AtomicOperation => ({
  kind: "settings",
  changes: [{ path: "appearance.theme", value }],
});
const put = (docId: string, data: unknown = { n: 1 }, patch: Partial<{ bookId: string; anchor: string }> = {}) =>
  ({ kind: "document.put", collection: "cards", id: docId, bookId: null, data, ...patch }) as AtomicOperation;

test("a preview only reads; its commit sends the book, the setting and the documents as one write", async () => {
  store.putDocument(id, "cards", "stale", { n: 0 }, { bookId: "book", anchor: "cfi" });
  const { transactions } = plugin();
  const operations = [
    retitle(),
    theme("dark"),
    put("fresh", { n: 1 }, { bookId: "book" }),
    { kind: "document.delete", collection: "cards", id: "stale" } as const,
  ];
  const preview = await transactions.preview(operations);
  expect(preview.operations).toEqual(operations);
  expect(preview.before).toEqual([
    { title: "Old title" },
    [{ path: "appearance.theme", target: { kind: "global" }, value: "system" }],
    null,
    { data: { n: 0 }, bookId: "book", anchor: "cfi" },
  ]);
  expect(store.commits).toEqual([]);
  expect(heard).toEqual([]);

  expect(await transactions.commit(preview.id)).toEqual({ id: preview.id, committed: true });
  expect(store.commits).toHaveLength(1);
  const [sent] = store.commits;
  expect(sent!.journal).toMatchObject({ id: preview.id, owner: "plugin:editor" });
  expect(sent!.events.filter((event) => event.type === "book.metadataEdited")).toMatchObject([
    { aggregateType: "book", aggregateId: "book", payload: { bookId: "book", title: "New title" } },
  ]);
  expect(sent!.settings).toEqual([{ key: THEME, expected: null, value: expect.stringContaining('"theme":"dark"') }]);
  expect(store.books.get("book")!.title).toBe("New title");
  expect(store.document(id, "cards", "fresh")).toMatchObject({ json: '{"n":1}', bookId: "book" });
  expect(store.document(id, "cards", "stale")).toBeNull();
  // The app itself follows: the settings mirror and everyone who listens for the book.
  expect(localKV.getItem(THEME)).toContain('"theme":"dark"');
  expect(heard.filter((event) => event.type === "book.metadataEdited")).toEqual([
    { type: "book.metadataEdited", payload: { bookId: "book", title: "New title" } },
  ]);
  expect(await transactions.receipt(preview.id)).toEqual({ id: preview.id, committed: true });

  // One preview is one write.
  await expect(transactions.commit(preview.id)).rejects.toMatchObject({ code: "transaction/preview-expired" });
  expect(store.commits).toHaveLength(1);
});

test.each([
  ["the book was edited", () => store.touchBook("book")],
  ["the setting was changed by another process", () => void store.settings.set(THEME, '{"theme":"light"}')],
  ["a document was rewritten", () => void store.putDocument(id, "cards", "kept", { n: 9 })],
])("a commit after %s changes nothing and says so", async (_, change) => {
  store.putDocument(id, "cards", "kept", { n: 0 });
  const { transactions } = plugin();
  const preview = await transactions.preview([retitle(), theme("dark"), put("kept", { n: 1 })]);
  change();
  const kept = store.document(id, "cards", "kept");
  await expect(transactions.commit(preview.id)).rejects.toMatchObject({ code: "transaction/conflict" });
  expect(store.books.get("book")!.title).toBe("Old title");
  expect(store.document(id, "cards", "kept")).toEqual(kept);
  // The mirror goes back to what the store holds, and nobody is told of a change that did not happen.
  expect(localKV.getItem(THEME)).toBeNull();
  expect(heard).toEqual([]);
  expect(await transactions.receipt(preview.id)).toBeNull();
  // A refused preview is spent: the plugin prepares a new one from what is there now.
  await expect(transactions.commit(preview.id)).rejects.toMatchObject({ code: "transaction/preview-expired" });
});

test("a setting changed in the app between the preview and the commit is a conflict, and the change stays", async () => {
  const { transactions } = plugin();
  const preview = await transactions.preview([theme("dark")]);
  await seedLocalKV({ [THEME]: '{"theme":"light"}' });
  await expect(transactions.commit(preview.id)).rejects.toMatchObject({ code: "transaction/conflict" });
  expect(localKV.getItem(THEME)).toBe('{"theme":"light"}');
});

test("a preview refuses what cannot be one transaction", async () => {
  const kept = store.putDocument(id, "cards", "kept", { n: 0 });
  const { transactions } = plugin({
    settingsAccess: { discover: ["*"], write: ["*"] },
  });
  const refused = async (operations: AtomicOperation[], code: string) =>
    expect(transactions.preview(operations)).rejects.toMatchObject({ code });
  await refused([retitle(), retitle("book", "Twice")], "transaction/invalid-operation");
  await refused(
    [theme("dark"), { kind: "settings", changes: [{ path: "appearance.motion", value: "reduced" }] }],
    "transaction/invalid-operation",
  );
  await refused([put("a"), { kind: "document.delete", collection: "cards", id: "a" }], "transaction/invalid-operation");
  await refused([], "transaction/invalid-operation");
  await refused([retitle("missing")], "reader/book-not-found");
  await refused([retitle("book", "Old title")], "transaction/no-changes");
  await refused([{ ...put("kept"), expectedRevision: "f".repeat(32) } as AtomicOperation], "transaction/conflict");
  // `null` says "not there yet"; for a document that exists it is as stale as any other revision.
  await refused([{ ...put("kept"), expectedRevision: null } as AtomicOperation], "transaction/conflict");
  await refused([{ ...put("new"), expectedRevision: kept } as AtomicOperation], "transaction/conflict");
  // Settings whose change reaches outside the store cannot be rolled back with it.
  for (const path of ["general.launchAtStartup", "general.fileAssociations", "general.keepRunningInBackground"])
    await refused([{ kind: "settings", changes: [{ path, value: true }] }], "transaction/invalid-operation");
  expect(store.commits).toEqual([]);

  // The revision and absence that are true are accepted; so is a check that only guards.
  const checked = await transactions.preview([
    { kind: "document.check", collection: "cards", id: "kept", expectedRevision: kept },
    { ...put("new"), expectedRevision: null } as AtomicOperation,
  ]);
  await transactions.commit(checked.id);
  expect(store.document(id, "cards", "kept")!.revision).toBe(kept);
  expect(store.document(id, "cards", "new")).not.toBeNull();
});

test("a document a check named holds the whole transaction back once it changes", async () => {
  store.putDocument(id, "cards", "index", { next: 1 });
  const { transactions } = plugin();
  const preview = await transactions.preview([
    { kind: "document.check", collection: "cards", id: "index" },
    put("card-1"),
  ]);
  store.putDocument(id, "cards", "index", { next: 2 });
  await expect(transactions.commit(preview.id)).rejects.toMatchObject({ code: "transaction/conflict" });
  expect(store.document(id, "cards", "card-1")).toBeNull();
});

test("a book that changes while the preview is being read is a conflict, not a mixed preview", async () => {
  const { transactions } = plugin();
  native.answer("library_get_book", ({ id: bookId }: { id: string }) => {
    store.touchBook(bookId);
    return store.books.get(bookId);
  });
  await expect(transactions.preview([retitle()])).rejects.toMatchObject({ code: "transaction/conflict" });
});

test("undo restores the book, the setting's absence and every document, and is itself a transaction", async () => {
  store.putDocument(id, "cards", "edited", { n: 0 }, { bookId: "book", anchor: "cfi" });
  store.putDocument(id, "cards", "removed", { n: 5 });
  const { transactions } = plugin();
  const done = await transactions.commit(
    (
      await transactions.preview([
        retitle(),
        theme("dark"),
        put("edited", { n: 1 }),
        put("created"),
        { kind: "document.delete", collection: "cards", id: "removed" },
      ])
    ).id,
  );
  const undo = await transactions.previewUndo(done.id);
  expect(undo.undoOf).toBe(done.id);
  expect(undo.operations).toEqual([
    { kind: "book.metadata", bookId: "book", patch: { title: "Old title" } },
    { kind: "settings", changes: [{ path: "appearance.theme", target: { kind: "global" }, value: "system" }] },
    { kind: "document.put", collection: "cards", id: "edited", data: { n: 0 }, bookId: "book", anchor: "cfi" },
    { kind: "document.delete", collection: "cards", id: "created" },
    { kind: "document.put", collection: "cards", id: "removed", data: { n: 5 }, bookId: null },
  ]);
  expect(store.books.get("book")!.title).toBe("New title");

  const undone = await transactions.commit(undo.id);
  expect(undone).toEqual({ id: undo.id, committed: true, undoOf: done.id });
  expect(await transactions.receipt(undo.id)).toEqual(undone);
  expect(store.books.get("book")!.title).toBe("Old title");
  expect(store.document(id, "cards", "edited")).toMatchObject({ json: '{"n":0}', bookId: "book", anchor: "cfi" });
  expect(store.document(id, "cards", "created")).toBeNull();
  expect(store.document(id, "cards", "removed")).toMatchObject({ json: '{"n":5}' });
  // Not "system" written out: the setting is unset again, as it was.
  expect(localKV.getItem(THEME)).toBeNull();

  await expect(transactions.previewUndo(undo.id)).rejects.toMatchObject({ code: "transaction/invalid-operation" });
  await expect(transactions.previewUndo("never-happened")).rejects.toMatchObject({
    code: "transaction/receipt-missing",
  });
});

test("undo leaves a document that was only checked as it is", async () => {
  const revision = store.putDocument(id, "cards", "index", { next: 1 });
  const { transactions } = plugin();
  const done = await transactions.commit(
    (await transactions.preview([{ kind: "document.check", collection: "cards", id: "index" }, put("card")])).id,
  );
  await transactions.commit((await transactions.previewUndo(done.id)).id);
  expect(store.document(id, "cards", "card")).toBeNull();
  expect(store.document(id, "cards", "index")!.revision).toBe(revision);
});

test("open settings follow the commit and its undo", async () => {
  const seen: unknown[] = [];
  const off = createSettingsDomain("system").events.subscribe((event) => void seen.push(event.changes));
  stops.push(async () => off());
  const { transactions } = plugin();
  const done = await transactions.commit((await transactions.preview([theme("dark")])).id);
  await transactions.commit((await transactions.previewUndo(done.id)).id);
  expect(seen).toEqual([
    [{ path: "appearance.theme", target: { kind: "global" }, value: "dark" }],
    [{ path: "appearance.theme", target: { kind: "global" }, value: "system" }],
  ]);
});

test.each([
  ["the book", () => store.touchBook("book")],
  ["a document", () => void store.putDocument(id, "cards", "card", { n: 7 })],
])("undo never overwrites a later change to %s", async (_, change) => {
  const { transactions } = plugin();
  const done = await transactions.commit((await transactions.preview([retitle(), put("card")])).id);
  change();
  const undo = await transactions.previewUndo(done.id);
  await expect(transactions.commit(undo.id)).rejects.toMatchObject({ code: "transaction/conflict" });
  expect(store.books.get("book")!.title).toBe("New title");
});

test("another plugin sees neither the receipt nor a way to undo it", async () => {
  const mine = plugin();
  const done = await mine.transactions.commit((await mine.transactions.preview([retitle()])).id);
  const theirs = plugin({ id: "stranger" });
  expect(await theirs.transactions.receipt(done.id)).toBeNull();
  await expect(theirs.transactions.previewUndo(done.id)).rejects.toMatchObject({ code: "transaction/receipt-missing" });
  const preview = await mine.transactions.preview([retitle("other")]);
  await expect(theirs.transactions.commit(preview.id)).rejects.toMatchObject({ code: "transaction/preview-expired" });
});

test("a plugin changes only what it was granted", async () => {
  const denied = { code: "plugin/permission-denied" };
  const reader = plugin({ id: "no-library", permissions: [] });
  await expect(reader.transactions.preview([retitle()])).rejects.toMatchObject(denied);
  // The one ungranted operation refuses the granted ones beside it.
  await expect(reader.transactions.preview([put("card"), retitle()])).rejects.toMatchObject(denied);

  const narrow = plugin({ id: "narrow", settingsAccess: { discover: ["*"], write: ["reading.*"] } });
  await expect(narrow.transactions.preview([theme("dark")])).rejects.toMatchObject(denied);
  const none = plugin({ id: "none", settingsAccess: {} });
  await expect(none.transactions.preview([theme("dark")])).rejects.toMatchObject(denied);
  const section = plugin({ id: "section", settingsAccess: { discover: ["*"], write: ["appearance.*"] } });
  await section.transactions.preview([theme("dark")]);

  expect(store.commits).toEqual([]);
});

test("a plugin limited to one book stays inside it", async () => {
  const outside = { code: "plugin/object-access-denied" };
  store.putDocument(id, "cards", "elsewhere", { n: 1 }, { bookId: "other" });
  store.putDocument(id, "cards", "unbound", { n: 1 });
  const { transactions } = plugin({ books: { mode: "book", bookId: "book" } });
  await expect(transactions.preview([retitle("other")])).rejects.toMatchObject(outside);
  await expect(transactions.preview([put("card", 1, { bookId: "other" })])).rejects.toMatchObject(outside);
  await expect(transactions.preview([put("card")])).rejects.toMatchObject(outside);
  // A document that belongs to another book cannot be taken over, deleted or used as a check.
  await expect(transactions.preview([put("elsewhere", 1, { bookId: "book" })])).rejects.toMatchObject(outside);
  for (const kind of ["document.delete", "document.check"] as const)
    for (const target of ["elsewhere", "unbound"])
      await expect(transactions.preview([{ kind, collection: "cards", id: target }])).rejects.toMatchObject(outside);
  // A setting for every book is not this book's.
  await expect(transactions.preview([theme("dark")])).rejects.toMatchObject({ code: "plugin/permission-denied" });

  const mine = await transactions.preview([retitle(), put("card", { n: 1 }, { bookId: "book" })]);
  await transactions.commit(mine.id);
  expect(store.books.get("book")!.title).toBe("New title");
});

test("a plugin limited to the open book loses its previews with that book", async () => {
  readingRuntime.begin("book");
  stops.push(async () => readingRuntime.closed());
  const { transactions } = plugin({ books: { mode: "current" } });
  const outside = { code: "plugin/object-access-denied" };
  await expect(transactions.preview([retitle("other")])).rejects.toMatchObject(outside);
  const kept = await transactions.preview([retitle()]);
  await transactions.commit(kept.id);
  const stale = await transactions.preview([put("card", { n: 1 }, { bookId: "book" })]);
  readingRuntime.begin("other");
  await expect(transactions.commit(stale.id)).rejects.toMatchObject(outside);
  expect(store.commits).toHaveLength(1);
  // Reopening the book is another session: only a new preview speaks for it.
  readingRuntime.begin("book");
  await expect(transactions.commit(stale.id)).rejects.toMatchObject({ code: "transaction/preview-expired" });
  await transactions.commit((await transactions.preview([put("card", { n: 1 }, { bookId: "book" })])).id);
  expect(store.commits).toHaveLength(2);

  // Deleting names no book of its own, and still speaks only for the book that was open.
  const removal = await transactions.preview([{ kind: "document.delete", collection: "cards", id: "card" }]);
  readingRuntime.begin("other");
  await expect(transactions.commit(removal.id)).rejects.toMatchObject(outside);
  expect(store.document(id, "cards", "card")).not.toBeNull();
});

test("a preview holds for five minutes exactly", async () => {
  jest.useFakeTimers({ now: 1_800_000_000_000 });
  const { transactions } = plugin();
  const kept = await transactions.preview([retitle()]);
  expect(kept.expiresAt).toBe(new Date(1_800_000_300_000).toISOString());
  jest.advanceTimersByTime(299_999);
  expect(await transactions.commit(kept.id)).toEqual({ id: kept.id, committed: true });
  const expired = await transactions.preview([retitle("other")]);
  jest.advanceTimersByTime(300_000);
  await expect(transactions.commit(expired.id)).rejects.toMatchObject({ code: "transaction/preview-expired" });
  expect(store.commits).toHaveLength(1);
});

test("sixteen previews may wait at once, and committing or refusing one makes room", async () => {
  const { transactions } = plugin();
  const waiting = [];
  for (let n = 0; n < 16; n += 1) waiting.push(await transactions.preview([put(`card-${n}`)]));
  await expect(transactions.preview([put("one-more")])).rejects.toMatchObject({ code: "transaction/quota-exceeded" });
  await transactions.commit(waiting[0]!.id);
  waiting.push(await transactions.preview([put("one-more")]));
  store.putDocument(id, "cards", "card-1", "changed");
  await expect(transactions.commit(waiting[1]!.id)).rejects.toMatchObject({ code: "transaction/conflict" });
  await transactions.preview([put("yet-another")]);
  await expect(transactions.preview([put("too-many")])).rejects.toMatchObject({ code: "transaction/quota-exceeded" });
});

test("a plugin's reactions share its sixteen waiting previews", async () => {
  const { context, transactions } = plugin({ permissions: ["library:write"] });
  const last = await transactions.preview([put("root-0")]);
  for (let n = 1; n < 10; n += 1) await transactions.preview([put(`root-${n}`)]);
  const reacted = Promise.withResolvers<unknown>();
  context.domains.library!.events.subscribe("book.metadataEdited", async (event) => {
    const reaction = context.withEvent(event).services.transactions;
    try {
      for (let n = 0; n < 6; n += 1) await reaction.preview([put(`reaction-${n}`)]);
      const refused = await reaction.preview([put("reaction-6")]).catch((error) => error);
      // Room made by one is room for the other.
      await transactions.commit(last.id);
      await reaction.preview([put("reaction-7")]);
      reacted.resolve(refused);
    } catch (error) {
      reacted.reject(error);
    }
  });
  broadcastDomainEvents([{ type: "book.metadataEdited", origin: "user", payload: { bookId: "book", title: "x" } }]);
  expect(await reacted.promise).toMatchObject({ code: "transaction/quota-exceeded" });
});

test("turning the plugin off drops its previews and refuses its calls", async () => {
  const { transactions, stop } = plugin();
  const preview = await transactions.preview([retitle()]);
  stops.pop();
  await stop();
  const refused = { code: "plugin/cancelled" };
  await expect((async () => transactions.commit(preview.id))()).rejects.toMatchObject(refused);
  await expect((async () => transactions.preview([retitle()]))()).rejects.toMatchObject(refused);
  expect(store.commits).toEqual([]);
});

test("a call cancelled before the store has it writes nothing; one cancelled after stands", async () => {
  const { transactions } = plugin();
  const options = { signal: AbortSignal.abort() };
  const waiting = await transactions.preview([retitle()]);
  const reads = native.calls.length;
  for (const call of [
    () => transactions.preview([retitle()], options),
    () => transactions.commit(waiting.id, options),
    () => transactions.receipt("any", options),
    () => transactions.previewUndo("any", options),
  ])
    await expect((async () => call())()).rejects.toMatchObject({ name: "AbortError" });
  expect(native.calls).toHaveLength(reads);

  const late = new AbortController();
  const preview = await transactions.preview([retitle()]);
  store.controls.arriving = () => late.abort();
  // Once the store has it, cancelling cannot pretend it did not happen.
  expect(await transactions.commit(preview.id, { signal: late.signal })).toEqual({ id: preview.id, committed: true });
  expect(await transactions.receipt(preview.id)).toEqual({ id: preview.id, committed: true });
  expect(store.books.get("book")!.title).toBe("New title");
  expect(heard.map((event) => event.type)).toEqual(["book.metadataEdited"]);
});

test("after a lost reply the receipt says the transaction happened", async () => {
  const { transactions } = plugin();
  const preview = await transactions.preview([retitle()]);
  store.controls.loseReply = true;
  await expect(transactions.commit(preview.id)).rejects.toMatchObject({ code: "ipc/unknown" });
  expect(await transactions.receipt(preview.id)).toEqual({ id: preview.id, committed: true });
});

test("stamps another ReadAware process took are minted again, under the same transaction", async () => {
  const { transactions } = plugin();
  const preview = await transactions.preview([retitle(), theme("dark")]);
  store.controls.stampsTaken = 2;
  expect(await transactions.commit(preview.id)).toEqual({ id: preview.id, committed: true });
  expect(store.commits).toHaveLength(3);
  // Every attempt is the same journal entry with event identities of its own.
  expect(new Set(store.commits.map((commit) => commit.journal.id)).size).toBe(1);
  const events = store.commits.flatMap((commit) => commit.events);
  expect(new Set(events.map((event) => event.id)).size).toBe(events.length);
  expect(heard.filter((event) => event.type === "book.metadataEdited")).toHaveLength(1);

  // A device that keeps losing the race reports it, with nothing applied.
  const again = await transactions.preview([retitle("book", "Third title")]);
  store.controls.stampsTaken = 99;
  await expect(transactions.commit(again.id)).rejects.toMatchObject({ code: "event/hlc-conflict" });
  expect(store.books.get("book")!.title).toBe("New title");
});

test("settings whose owners change while the write is sent again are looked at anew", async () => {
  const { transactions } = plugin();
  const preview = await transactions.preview([theme("dark")]);
  // Another process takes the stamp; meanwhile a plugin that adds settings of its own is installed.
  store.controls.stampsTaken = 1;
  const installed = getDefaultStore().get(installedPluginsAtom);
  stops.push(async () => getDefaultStore().set(installedPluginsAtom, installed));
  store.controls.arriving = () => {
    const manifest = { id: "newcomer", name: "Newcomer", version: "1", schemaVersion: 1, requires: {} };
    getDefaultStore().set(installedPluginsAtom, [...installed, { manifest, enabled: true }]);
  };
  await expect(transactions.commit(preview.id)).rejects.toMatchObject({ code: "transaction/conflict" });
  expect(store.commits).toHaveLength(1);
  expect(localKV.getItem(THEME)).toBeNull();
});
