import { withDomainBackup } from "@/platform/domain-write-gate";
import { afterEach, expect, spyOn, test } from "bun:test";
import type { TFunction } from "i18next";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import * as blobs from "@/platform/blob-store";
import * as events from "@/platform/domain-events";
import * as library from "./library-db";
import { importBook, pendingImportPlaceholder } from "./book-import";
import { KnownFiles } from "./import-shelf";
import type { BookImportSource } from "./library-types";
import { ResourceOwner, type ResourceAdapter } from "@/services/resource-owner";
import { importResourceBook } from "@/domain/library-resource-import";

const source: BookImportSource = {
  kind: "native-resource",
  resourceId: "private-native-id",
  name: "book.txt",
  size: 7,
  type: "text/plain",
};
const t = ((key: string) => key) as TFunction<"shelf">;
const hlc = { wallMs: 1_700_000_000_000, counter: 0, deviceId: "device-a" };
/** An event row of the import's commit, as the native side returns it. */
const committed = (id: string, type: string, stamp: typeof hlc, payload: Record<string, unknown>) => ({
  id,
  type,
  hlc: stamp,
  schemaVersion: 1,
  aggregateType: "book",
  aggregateId: "new",
  actorId: null,
  origin: "local",
  createdAt: "2023-11-14T22:13:20.000Z",
  payload,
});
/** What `library_import` answers for a committed import. */
const imported = {
  status: "imported",
  book: libraryBookRow("new", {
    title: "New book",
    format: "txt",
    fileName: "book.txt",
    mimeType: "text/plain",
    fileSize: 7,
  }),
  cover: "none",
  metadataDeferred: false,
  events: [
    committed("event-imported", "book.imported", hlc, {
      bookId: "new",
      title: "New book",
      fileSize: 7,
      sourceSha256: "content-hash",
    }),
    committed("event-cover", "book.coverExtracted", { ...hlc, counter: 1 }, { bookId: "new", status: "none" }),
  ],
};
const restore: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of restore.splice(0).reverse()) cleanup();
});

function setup() {
  const native = installNativeShell()
    // A file's bytes are staged under an import intent the import then clears.
    .answer("library_begin_import", null)
    .answer("library_finish_import", null)
    .answer("library_import", imported)
    // The placeholder's format is settled by the file's first bytes.
    .answer("resource_read", new TextEncoder().encode("A book.").buffer)
    .answer("read_book_head", new TextEncoder().encode("A book.").buffer)
    // A changed library has the app read the reading time again (state/ui), once that module is loaded.
    .answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] });
  restore.push(() => native.restore());
  const put = spyOn(blobs, "putDesktopBlob").mockResolvedValue({ sha256: "content-hash", byteSize: 7 });
  const broadcast = spyOn(events, "broadcastDomainEventDrafts").mockImplementation(() => {});
  const observe = spyOn(events, "observeCommittedStamps").mockImplementation(() => {});
  const book = pendingImportPlaceholder("existing", source, "txt");
  const get = spyOn(library, "getBookRecord").mockResolvedValue(book);
  for (const mock of [put, broadcast, observe, get]) restore.push(() => mock.mockRestore());
  return { native, put, broadcast, observe, get, book };
}
/** What was asked of the shell beyond a look at the file's first bytes. */
const beyondLooking = (native: NativeShell) =>
  native.calls.filter(({ command }) => command !== "resource_read" && command !== "read_book_head");
/** The request of the last `library_import` call. */
function lastImport(native: NativeShell) {
  return (native.callsTo("library_import").at(-1) as { request: Record<string, unknown> } | undefined)?.request;
}

test("an import records recovery ownership before bytes and releases it after a failed import", async () => {
  const f = setup(),
    order: string[] = [];
  f.native.fail("library_import", "fs/no-space", "import failed");
  f.put.mockImplementation(async () => {
    order.push("bytes");
    return { sha256: "content-hash", byteSize: 7 };
  });
  await expect(importBook({ kind: "file", file: new File(["content"], "book.txt") }, { t })).rejects.toMatchObject({
    code: "fs/no-space",
  });
  const commands = f.native.calls.map((call) => call.command);
  // The bytes are written between beginning the import and importing them.
  expect(commands).toEqual(["library_begin_import", "library_import", "library_finish_import"]);
  expect(order).toEqual(["bytes"]);
  expect(f.broadcast).not.toHaveBeenCalled();
});

test("cleanup failure cannot hide the original import failure and leaves the native intent for recovery", async () => {
  const f = setup();
  f.native.fail("library_finish_import", "fs/permission", "file release failed");
  f.native.fail("library_import", "fs/no-space", "import failed");
  await expect(importBook({ kind: "file", file: new File(["content"], "book.txt") }, { t })).rejects.toMatchObject({
    code: "fs/no-space",
  });
});

test("resource imports run natively and use content deduplication even with matching name and size", async () => {
  const { native, put, broadcast, observe, book } = setup();
  const result = await importBook(source, { t, knownFiles: new KnownFiles([book]), origin: "plugin:fixture" });
  expect(result.status).toBe("imported");
  expect(lastImport(native)).toEqual({
    bookId: expect.any(String),
    fileName: "book.txt",
    mimeType: "text/plain",
    sourcePath: null,
    origin: "plugin:fixture",
    dedupeByName: false,
    source: { kind: "resource", id: "private-native-id" },
  });
  expect(put).not.toHaveBeenCalled();
  expect(observe).toHaveBeenCalledWith([hlc, { ...hlc, counter: 1 }]);
  expect(broadcast.mock.calls[0]?.[0]?.[0]).toMatchObject({
    type: "book.imported",
    origin: "plugin:fixture",
    payload: { sourceSha256: "content-hash", fileSize: 7, title: "New book" },
  });
});

test("native resource duplicate receipt points to the existing book without another import event", async () => {
  const { native, put, broadcast, book } = setup();
  native.answer("library_import", { status: "duplicate", book: libraryBookRow(book.id) });
  expect(await importBook(source, { t, knownFiles: new KnownFiles([book]) })).toEqual({ status: "duplicate", book });
  expect(broadcast).not.toHaveBeenCalled();
  expect(put).not.toHaveBeenCalled();
});

test("external paths carry native admission epochs while manual paths do not", async () => {
  const { native } = setup();
  const path: BookImportSource = { kind: "native-path", path: "/books/book.txt", name: "book.txt", size: 7 };
  await importBook({ ...path, externalOpenEpoch: "accepted-batch" }, { t });
  expect(lastImport(native)).toEqual({
    bookId: expect.any(String),
    fileName: "book.txt",
    mimeType: null,
    sourcePath: null,
    origin: null,
    dedupeByName: true,
    externalOpenEpoch: "accepted-batch",
    source: { kind: "path", path: path.path },
  });
  await importBook(path, { t });
  expect(lastImport(native)).not.toHaveProperty("externalOpenEpoch");
});

test("revoked native admission cannot announce an import event", async () => {
  const { native, broadcast } = setup();
  native.fail("library_import", "ui/unavailable", "External request revoked");
  await expect(
    importBook(
      { kind: "native-path", path: "/books/book.txt", name: "book.txt", size: 7, externalOpenEpoch: "revoked-batch" },
      { t },
    ),
  ).rejects.toMatchObject({ code: "ui/unavailable" });
  expect(broadcast).not.toHaveBeenCalled();
});

test("cancellation prevents the native import but does not abandon an already accepted one", async () => {
  const { native, broadcast } = setup();
  await expect(importBook(source, { t, signal: AbortSignal.abort() })).rejects.toBeDefined();
  expect(native.calls).toEqual([]);
  const controller = new AbortController();
  native.answer("library_import", () => {
    controller.abort();
    return imported;
  });
  expect((await importBook(source, { t, signal: controller.signal })).status).toBe("imported");
  expect(broadcast).toHaveBeenCalledTimes(1);
});

test("a cancelled file read writes no blob; cancellation during the accepted blob write still finalizes", async () => {
  const { native, put, broadcast } = setup();
  const file = new File(["content"], "book.txt"),
    controller = new AbortController();
  const bytes = spyOn(file, "arrayBuffer").mockImplementation(async () => {
    controller.abort();
    return new ArrayBuffer(7);
  });
  try {
    await expect(importBook({ kind: "file", file }, { t, signal: controller.signal })).rejects.toBeDefined();
    expect(put).not.toHaveBeenCalled();
    expect(native.calls).toEqual([]);
    expect(broadcast).not.toHaveBeenCalled();
  } finally {
    bytes.mockRestore();
  }
  const accepted = new AbortController();
  put.mockImplementation(async () => {
    accepted.abort();
    return { sha256: "content-hash", byteSize: 7 };
  });
  expect((await importBook({ kind: "file", file }, { t, signal: accepted.signal })).status).toBe("imported");
  expect(broadcast).toHaveBeenCalledTimes(1);
});

test("prepared UI cancellation and resource admission failure prevent the first durable write", async () => {
  const { native, put, broadcast } = setup(),
    controller = new AbortController();
  await expect(
    importBook(source, { t, signal: controller.signal, onPrepared: () => controller.abort() }),
  ).rejects.toBeDefined();
  const failure = new Error("Resource lease retired");
  await expect(
    importBook(source, {
      t,
      beforeWrite: () => {
        throw failure;
      },
    }),
  ).rejects.toBe(failure);
  expect(put).not.toHaveBeenCalled();
  expect(beyondLooking(native)).toEqual([]);
  expect(broadcast).not.toHaveBeenCalled();
});

test.each(["imported", "duplicate"])(
  "resource domain preserves %s through cancellation and resource-owner retirement",
  async (status) => {
    const { native, book } = setup(),
      controller = new AbortController();
    const list = spyOn(library, "listLibraryBooks").mockResolvedValue([book]);
    restore.push(() => list.mockRestore());
    let released = false,
      retiring: Promise<void> | undefined;
    const unexpected = async () => {
      throw new Error("Unexpected resource operation during import");
    };
    const adapter: ResourceAdapter = {
      create: async () => ({ id: "native-import", name: "book.txt", size: 7, mimeType: "text/plain" }),
      commit: async () => {},
      release: async () => {
        released = true;
      },
      pick: unexpected,
      openBook: unexpected,
      openCover: unexpected,
      read: unexpected,
      append: unexpected,
      save: unexpected,
      copyImage: unexpected,
      imagePreview: unexpected,
    };
    const owner = new ResourceOwner(adapter, () => {});
    try {
      const ref = await owner.create({ name: "book.txt" });
      await owner.commit(ref.id);
      native.answer("library_import", () => {
        controller.abort();
        retiring = owner.dispose();
        expect(released).toBe(false);
        return status === "duplicate" ? { status, book: libraryBookRow(book.id) } : imported;
      });
      expect(await importResourceBook(owner, ref.id, "agent", controller.signal)).toMatchObject({
        status,
        book: { id: book.id },
      });
      await retiring;
      expect(released).toBe(true);
    } finally {
      await owner.dispose();
    }
  },
);

test("backup drains an accepted import through its book event and rejects a fresh native import", async () => {
  const f = setup(),
    entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  f.native.answer("library_import", async () => {
    entered.resolve();
    await release.promise;
    return imported;
  });
  const work = importBook(source, { t });
  await entered.promise;
  let captured = false;
  const backup = withDomainBackup(async () => {
    captured = true;
    expect(f.broadcast).toHaveBeenCalled();
    const before = beyondLooking(f.native).length;
    await expect(importBook(source, { t })).rejects.toMatchObject({ code: "backup/busy" });
    expect(beyondLooking(f.native)).toHaveLength(before);
  });
  await Bun.sleep(0);
  expect(captured).toBe(false);
  release.resolve();
  expect((await work).status).toBe("imported");
  await backup;
});

test("folder imports record where the file was found; single files record nothing", async () => {
  const { native } = setup();
  const path: BookImportSource = { kind: "native-path", path: "/books/Sci-fi/book.txt", name: "book.txt", size: 7 };
  await importBook({ ...path, sourcePath: "books/Sci-fi/book.txt" }, { t });
  expect(lastImport(native)).toMatchObject({ fileName: "book.txt", sourcePath: "books/Sci-fi/book.txt" });
  await importBook(path, { t });
  expect(lastImport(native)?.sourcePath).toBeNull();
});
