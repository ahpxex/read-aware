import { withDomainBackup } from "@/platform/domain-write-gate";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { JSDOM } from "jsdom";
import { AppError } from "@read-aware/core";
import * as library from "./library-db";
import * as events from "@/platform/domain-events";
import { pendingImportPlaceholder } from "./book-import";
import { onAppEvent } from "@/platform/app-events";
import * as parsing from "@/features/reader/lib/parse-book";
import {
  enrichFromOpenBook,
  enrichmentQueue,
  metadataNeedsEnrichment,
  metadataPending,
  scheduleCatchUpEnrichment,
} from "./book-enrichment";
import type { FoliateBook } from "@/features/reader/lib/foliate-engine";

let native: NativeShell;
const restore: Array<() => void> = [];
beforeEach(() => {
  native = installNativeShell();
});
afterEach(() => {
  for (const cleanup of restore.splice(0).reverse()) cleanup();
  native.restore();
});
function fixture() {
  const book = pendingImportPlaceholder(
    crypto.randomUUID(),
    { kind: "native-path", path: "/private/book.pdf", name: "book.pdf", size: 10 },
    "pdf",
  );
  const get = spyOn(library, "getBookRecord").mockResolvedValue(book);
  const commit = spyOn(events, "commitDomainEvents").mockResolvedValue({ appended: 1, applied: 1 });
  restore.push(
    () => get.mockRestore(),
    () => commit.mockRestore(),
  );
  return { book, get, commit };
}

test("cover extraction failure stays retryable instead of committing a false no-cover verdict", async () => {
  const f = fixture();
  f.book.title = "Custom title";
  const parsed = {
    metadata: {},
    sections: [],
    getCover: async () => {
      throw new AppError("fs/not-found", "missing image");
    },
  } as unknown as FoliateBook;
  await enrichFromOpenBook(f.book, parsed);
  expect(enrichmentQueue.snapshot(f.book.id)).toMatchObject({ phase: "failed", errorCode: "fs/not-found" });
  expect(f.commit).not.toHaveBeenCalled();
  parsed.getCover = async () => null;
  await enrichFromOpenBook(f.book, parsed);
  expect(enrichmentQueue.snapshot(f.book.id).phase).toBe("completed");
  expect(f.commit.mock.calls[0]?.[0]).toMatchObject({ type: "book.coverExtracted", payload: { status: "none" } });
});

test("parsed metadata keeps observed custom fields and retry eligibility covers non-PDF formats", async () => {
  const f = fixture();
  f.book.coverStatus = "none";
  const latest = { ...f.book, title: "My title", author: "My author" };
  f.get.mockResolvedValue(latest);
  const parsed = {
    metadata: { title: "Parsed title", author: "Parsed author" },
    sections: [],
  } as unknown as FoliateBook;
  await enrichFromOpenBook(f.book, parsed);
  expect(f.commit).not.toHaveBeenCalled();
  expect(enrichmentQueue.snapshot(f.book.id)).toMatchObject({ phase: "skipped", reason: "not-needed" });
  expect(metadataNeedsEnrichment({ ...f.book, format: "epub" })).toBe(true);
  expect(metadataNeedsEnrichment({ ...latest, format: "epub" })).toBe(false);
});

test("cover preparation may await backup, but file persistence and its verdict drain together", async () => {
  const f = fixture(),
    entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  let prepared = false;
  const parsed = {
    metadata: {},
    sections: [],
    getCover: async () => {
      await withDomainBackup(async () => {
        prepared = true;
      });
      return new Blob(["cover"], { type: "image/png" });
    },
  } as unknown as FoliateBook;
  native.answer("library_put_cover", async () => {
    entered.resolve();
    await release.promise;
    return { coverBlobKey: `cover:${f.book.id}`, sha256: "hash" };
  });
  const work = enrichFromOpenBook(f.book, parsed);
  await entered.promise;
  expect(prepared).toBe(true);
  let captured = false;
  const backup = withDomainBackup(async () => {
    captured = true;
    expect(f.commit).toHaveBeenCalled();
  });
  await Bun.sleep(0);
  expect(captured).toBe(false);
  release.resolve();
  await work;
  await backup;
  expect(f.commit.mock.calls[0]?.[0]).toMatchObject({ type: "book.coverExtracted", payload: { status: "ready" } });
});

test("a book removed during cover preparation is rechecked before writing any cover or verdict", async () => {
  const f = fixture();
  const parsed = {
    metadata: {},
    sections: [],
    getCover: async () => {
      f.get.mockResolvedValue(null);
      return new Blob(["cover"]);
    },
  } as unknown as FoliateBook;
  // Nothing is answered: a removed book must not be written to.
  await enrichFromOpenBook(f.book, parsed);
  expect(native.calls).toEqual([]);
  expect(f.commit).not.toHaveBeenCalled();
  expect(enrichmentQueue.snapshot(f.book.id)).toMatchObject({ phase: "skipped", reason: "book-removed" });
});

/** A cover on record whose bytes never reached this device, on a book whose file is here. */
function missingCover(format: "epub" | "cbr" = "epub") {
  const f = fixture();
  Object.assign(f.book, { format, coverStatus: "ready", coverBlobKey: `cover:${f.book.id}`, coverLocal: false });
  const changed: string[] = [];
  const stop = onAppEvent("book-changed", ({ bookId }) => changed.push(bookId));
  restore.push(() => stop());
  return { ...f, changed };
}

async function settled(until: () => boolean) {
  for (let turn = 0; turn < 200 && !until(); turn++) await new Promise((resolve) => setTimeout(resolve, 0));
  expect(until()).toBe(true);
}

test("a cover on record but missing here is restored from the local file once, with no new verdict", async () => {
  const f = missingCover();
  native.answer("library_restore_local_cover", "restored");
  scheduleCatchUpEnrichment([f.book]);
  await settled(() => f.changed.includes(f.book.id));
  expect(native.calls.map((call) => call.command)).toEqual(["library_restore_local_cover"]);
  expect(native.callsTo("library_restore_local_cover")).toEqual([{ bookId: f.book.id }]);
  // A shelf reload before the repaint lands does not ask again.
  scheduleCatchUpEnrichment([f.book]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(native.calls).toHaveLength(1);
  expect(f.commit).not.toHaveBeenCalled();
});

test("a missing cover only the engine can read is extracted by the engine job and stored without a verdict", async () => {
  const f = missingCover("cbr");
  const file = spyOn(library, "openLocalBookFile").mockResolvedValue(new File(["comic"], "book.cbr"));
  const destroyed = { value: false };
  const parse = spyOn(parsing, "parseBookFile").mockResolvedValue({
    metadata: {},
    sections: [],
    getCover: async () => new Blob(["cover"], { type: "image/png" }),
    destroy: async () => {
      destroyed.value = true;
    },
  } as unknown as FoliateBook);
  native
    .answer("library_restore_local_cover", "engine")
    .answer("library_put_cover", { coverBlobKey: `cover:${f.book.id}`, sha256: "hash" });
  restore.push(
    () => file.mockRestore(),
    () => parse.mockRestore(),
  );
  scheduleCatchUpEnrichment([f.book]);
  await settled(() => enrichmentQueue.snapshot(f.book.id).phase === "completed");
  expect(native.calls.map((call) => call.command)).toEqual(["library_restore_local_cover", "library_put_cover"]);
  expect(f.changed).toContain(f.book.id);
  expect(f.commit).not.toHaveBeenCalled();
  expect(destroyed.value).toBe(true);
});

test("a deferred import settles once the engine pass ran, without touching custom fields", async () => {
  const f = fixture();
  f.book.coverStatus = "none";
  const latest = { ...f.book, title: "My title", author: "My author", metadataStatus: "deferred" as const };
  f.get.mockResolvedValue(latest);
  const parsed = { metadata: { title: "Parsed title" }, sections: [] } as unknown as FoliateBook;
  await enrichFromOpenBook(latest, parsed);
  expect(f.commit).toHaveBeenCalledTimes(1);
  // Settled, and the user's title is left alone (no metadataEdited).
  expect(f.commit.mock.calls[0]).toHaveLength(1);
  expect(f.commit.mock.calls[0]?.[0]).toMatchObject({
    type: "book.metadataSettled",
    payload: { bookId: f.book.id },
  });
});

test("metadata waits on the engine by recorded status, and by the file-name heuristic only for older books", () => {
  const { book } = fixture();
  // The placeholder's title is the file-name guess.
  expect(metadataPending({ ...book, metadataStatus: "settled" })).toBe(false);
  expect(metadataPending({ ...book, metadataStatus: "deferred", title: "Real title" })).toBe(true);
  expect(metadataPending({ ...book, metadataStatus: null })).toBe(true);
  expect(metadataPending({ ...book, metadataStatus: null, title: "Real title" })).toBe(false);
});

/**
 * Opening sections that each show one image `width` × `height` (null for a
 * section without one), with the browser's decoder standing in: it reads the
 * size back from the image's own bytes and counts the bitmaps still open.
 */
function illustrated(images: Array<{ width: number; height: number; linear?: "no" } | null>) {
  const decoder = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
  const open = { count: 0, decoded: 0 };
  Object.defineProperty(globalThis, "createImageBitmap", {
    configurable: true,
    value: async (blob: Blob) => {
      const size = JSON.parse(await blob.text()) as { width: number; height: number };
      open.count++;
      open.decoded++;
      return { ...size, close: () => open.count-- };
    },
  });
  restore.push(() => {
    if (decoder) Object.defineProperty(globalThis, "createImageBitmap", decoder);
    else Reflect.deleteProperty(globalThis, "createImageBitmap");
  });
  const sections = images.map((image) => {
    const body = image
      ? `<img src="${URL.createObjectURL(new Blob([JSON.stringify(image)], { type: "image/png" }))}">`
      : "<p>Words</p>";
    return { linear: image?.linear, createDocument: async () => new JSDOM(body).window.document };
  });
  return { open, parsed: { metadata: {}, sections, getCover: async () => null } as unknown as FoliateBook };
}

/** The size of the image stored as the book's cover, or null when none was. */
async function coverFrom(images: Parameters<typeof illustrated>[0]) {
  const f = fixture();
  f.book.title = "Custom title";
  const { open, parsed } = illustrated(images);
  const covers: Array<{ width: number; height: number }> = [];
  native.answer("library_put_cover", (bytes: Uint8Array) => {
    covers.push(JSON.parse(new TextDecoder().decode(bytes)));
    return { coverBlobKey: `cover:${f.book.id}`, sha256: "hash" };
  });
  await enrichFromOpenBook(f.book, parsed);
  expect(open.count).toBe(0); // every image decoded to be measured is let go
  const cover = covers[0];
  expect(f.commit.mock.calls.at(-1)?.[0]).toMatchObject({ payload: { status: cover ? "ready" : "none" } });
  return { cover: cover ? [cover.width, cover.height] : null, decoded: open.decoded };
}

test("a book without a cover shows its first image at least 120 px on its short side", async () => {
  expect(await coverFrom([null, { width: 119, height: 900 }, { width: 400, height: 119 }])).toEqual({
    cover: null,
    decoded: 2,
  });
  expect(
    await coverFrom([
      { width: 90, height: 90 },
      { width: 120, height: 400 },
      { width: 800, height: 800 },
    ]),
  ).toEqual({ cover: [120, 400], decoded: 2 });
  expect((await coverFrom([{ width: 300, height: 120 }])).cover).toEqual([300, 120]);
});

test("the search for a cover image opens six sections of the reading order, not the whole book", async () => {
  const art = { width: 600, height: 800 };
  const words = (count: number) => Array.from({ length: count }, () => null);
  expect((await coverFrom([...words(5), art])).cover).toEqual([600, 800]);
  expect((await coverFrom([...words(6), art])).cover).toBeNull();
  // Sections outside the reading order are neither searched nor counted.
  expect((await coverFrom([{ ...art, width: 700, linear: "no" }, ...words(5), art])).cover).toEqual([600, 800]);
});
