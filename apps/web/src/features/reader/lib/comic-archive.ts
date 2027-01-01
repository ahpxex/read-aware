/**
 * Comic archives libarchive reads — RAR (`.cbr`), 7z (`.cb7`), tar (`.cbt`) — as foliate books.
 *
 * The engine reads `.cbz` because a ZIP reader is already in it; RAR, 7z and
 * tar need a decoder of their own. This is that decoder (libarchive as WASM, in
 * a worker, so decoding never blocks the reader) behind the same loader the
 * engine's comic book reads a ZIP through: which files are pages, their order
 * and what a page shows are decided in one place, `comic-book.ts`.
 *
 * Pages are extracted one at a time, on demand: a scanned volume runs to
 * hundreds of megabytes and the reader only ever shows a spread.
 */
import { Archive } from "libarchive.js";
import { AppError } from "@read-aware/core";
import { makeComicBook } from "@foliate/comic-book";
import type { FoliateBook } from "./foliate-engine";

/** Served as a static asset, like the reading engine — see its `VENDOR.md`. */
const WORKER_URL = "/libarchive/worker-bundle.js";

let initialized = false;

function ensureInitialized() {
  if (initialized) return;
  Archive.init({ workerUrl: WORKER_URL });
  initialized = true;
}

export async function buildComicArchiveBook(file: File): Promise<FoliateBook> {
  ensureInitialized();
  const archive = await Archive.open(file);
  let closed = false;
  const close = async () => {
    closed = true;
    await archive.close();
  };
  try {
    // CompressedFile leaves retain an archive back-reference. Let the public
    // flattening API recognize them instead of traversing their internals.
    const files: Array<{ path: string; file: { name: string } | string }> = await archive.getFilesArray();
    const entries = files.map(({ path, file }) => ({ filename: path + (typeof file === "string" ? file : file.name) }));
    const book = makeComicBook(
      {
        entries,
        // The archive is in memory: what does not come out of it now never will.
        loadBlob: async (path) => {
          try {
            return await archive.extractSingleFile(path);
          } catch (cause) {
            if (closed) throw cause;
            throw new AppError("book/parse-failed", `Comic page could not be unpacked: ${path}`, { cause });
          }
        },
        getSize: () => 1000,
      },
      file,
    );
    return {
      ...book,
      // An archive of pages names no title; the file name is the library's fallback, not metadata.
      metadata: { title: "", author: "" },
      destroy: async () => {
        book.destroy();
        await close();
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
