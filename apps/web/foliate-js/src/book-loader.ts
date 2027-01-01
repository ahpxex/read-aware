import type { Book, BookFile } from "./book.js";
import type { ComicArchiveLoader } from "./comic-book.js";
import type { Archive } from "./epub-resources.js";
import type { PalmRecords } from "./mobi.js";
import type { RangeSource } from "./vendor/zip.js";
import { decodeEntryText } from "./entry-text.js";
import { BookParseError } from "./errors.js";
import { rebuildZipDirectory } from "./zip-directory.js";

/**
 * READAWARE: a ZIP container (EPUB, CBZ) opened outside the engine — the
 * app's native book archive, which reads the file where it is stored. The
 * engine asks it for the documents it parses and never sees the file.
 */
export type BookArchive = Archive &
  ComicArchiveLoader & {
    readonly name?: string;
    readonly type: string;
  };
export type BookInput = string | BookFile | FileSystemDirectoryEntry | BookArchive | PalmRecords;
export class ResponseError extends Error {}
export class NotFoundError extends Error {}
export class UnsupportedTypeError extends Error {
  readonly code = "book/unsupported-format";
}

/** READAWARE: the text of a Palm database that holds nothing else, or null when `file` is none; what is made of it is the app's. */
export const readPalmDoc = async (file: BookFile): Promise<Uint8Array | null> =>
  (await import("./mobi.js")).readPalmDoc(file);

const hasSignature = async (file: BookFile, signature: number[]) => {
  const bytes = new Uint8Array(await file.slice(0, signature.length).arrayBuffer());
  return signature.every((byte, index) => bytes[index] === byte);
};
/** READAWARE: PDF allows something to stand before its first line, and files saved with their HTTP headers have it. */
const PDF_HEADER_BYTES = 1024;
const isPDF = async (file: BookFile) => {
  const head = new Uint8Array(await file.slice(0, PDF_HEADER_BYTES).arrayBuffer());
  return new TextDecoder("latin1").decode(head).includes("%PDF-");
};
const hasExtension = (file: { readonly name?: string }, ...extensions: string[]) =>
  extensions.some((extension) => file.name?.toLowerCase().endsWith(extension));
const isComicBook = (file: { readonly name?: string; readonly type: string }) =>
  file.type === "application/vnd.comicbook+zip" || hasExtension(file, ".cbz");

const textOf = async (file: Blob | null | undefined) =>
  file ? decodeEntryText(new Uint8Array(await file.arrayBuffer())) : null;

/** A ZIP the webview unpacks itself; one that lost its directory has what is left of its entries. */
const makeZipLoader = async (file: BookFile) => {
  const [{ configure, ZipReader, BlobReader, BlobWriter }, { RawInflateStream }] = await Promise.all([
    import("./vendor/zip.js"),
    import("./inflate-stream.js"),
  ]);
  configure({ useWebWorkers: false, DecompressionStreamZlib: RawInflateStream });
  // The reader asks for ranges (`slice().arrayBuffer()`), so a file kept
  // outside the webview is read where the archive is read: its directory,
  // then the entries wanted. Copying it into a Blob first read all of it.
  const unreached = new WeakSet<object>();
  const reach = async (bytes: Promise<ArrayBuffer>) => {
    try {
      return await bytes;
    } catch (error) {
      if (typeof error === "object" && error) unreached.add(error);
      throw error;
    }
  };
  const entriesIn = (source: RangeSource) => new ZipReader(new BlobReader(source)).getEntries();
  const entries = await entriesIn({
    size: file.size,
    slice: (start, end) => ({ arrayBuffer: () => reach(file.slice(start, end).arrayBuffer()) }),
    arrayBuffer: () => reach(file.arrayBuffer()),
  }).catch(async (error: unknown) => {
    if (typeof error === "object" && error && unreached.has(error)) throw error;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const directory = rebuildZipDirectory(bytes);
    if (!directory) throw new BookParseError(`The archive has no entries: ${String(error)}`);
    return entriesIn(new Blob([bytes, directory]));
  });
  const map = new Map(entries.map((entry) => [entry.filename, entry]));
  const loadBlob = async (name: string, type?: string) => {
    try {
      return (await map.get(name)?.getData(new BlobWriter(type))) ?? null;
    } catch (error) {
      // What was read and does not unpack never will; what could not be reached may be the next time.
      if (typeof error === "object" && error && unreached.has(error)) throw error;
      throw new BookParseError(`Entry ${name} of the archive cannot be unpacked: ${String(error)}`);
    }
  };
  return {
    entries,
    loadText: async (name: string) => textOf(await loadBlob(name)),
    loadBlob,
    getSize: (name: string) => map.get(name)?.uncompressedSize ?? 0,
  };
};

const isFileEntry = (entry: FileSystemEntry): entry is FileSystemFileEntry => entry.isFile;
const isDirectoryEntry = (entry: FileSystemEntry): entry is FileSystemDirectoryEntry => entry.isDirectory;

export const getFileEntries = async (entry: FileSystemEntry): Promise<FileSystemFileEntry[]> => {
  if (isFileEntry(entry)) return [entry];
  if (!isDirectoryEntry(entry)) return [];
  const reader = entry.createReader();
  const children: FileSystemEntry[] = [];
  // A directory reader returns batches, not necessarily the entire directory.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) break;
    children.push(...batch);
  }
  return (await Promise.all(children.map(getFileEntries))).flat();
};

const makeDirectoryLoader = async (entry: FileSystemDirectoryEntry) => {
  const entries = await getFileEntries(entry);
  const files = await Promise.all(
    entries.map(async (child) => {
      const file = await new Promise<File>((resolve, reject) => child.file(resolve, reject));
      return [child.fullPath.slice(entry.fullPath.length + 1), file] as const;
    }),
  );
  const map = new Map(files);
  return {
    entries: files.map(([filename]) => ({ filename })),
    loadText: (name: string) => textOf(map.get(name)),
    loadBlob: (name: string) => map.get(name) ?? null,
    getSize: (name: string) => map.get(name)?.size ?? 0,
  };
};

const fetchFile = async (url: string): Promise<File> => {
  const response = await fetch(url);
  if (!response.ok) throw new ResponseError(`${response.status} ${response.statusText}`, { cause: response });
  const blob = await response.blob();
  return new File([blob], new URL(response.url).pathname, { type: blob.type });
};

/**
 * READAWARE: `format` is what the caller found the file to be, for the ones
 * their own names and types do not tell (see `settleFormat` in the app): a ZIP
 * is a comic or an FB2 by it, whatever it is called.
 */
export const makeBook = async (input: BookInput, format?: "cbz" | "epub" | "fb2"): Promise<Book> => {
  const file = typeof input === "string" ? await fetchFile(input) : input;
  if ("isDirectory" in file) {
    const { EPUB } = await import("./epub.js");
    return new EPUB(await makeDirectoryLoader(file)).init();
  }
  if ("entries" in file) {
    if (isComicBook(file)) {
      const { makeComicBook } = await import("./comic-book.js");
      return makeComicBook(file, file);
    }
    const { EPUB } = await import("./epub.js");
    return new EPUB(file).init();
  }
  if ("recordLengths" in file) {
    // READAWARE: a Palm database the app reads where it is stored (MOBI, AZW3).
    const { MOBI } = await import("./mobi.js");
    // Fonts arrive decoded from such a source; this is only reached if one does not.
    const unzlib = async (data: Uint8Array) => (await import("./vendor/fflate.js")).unzlibSync(data);
    return new MOBI({ unzlib }).open(file);
  }
  if (!file.size) throw new NotFoundError("File not found");
  if (await hasSignature(file, [0x50, 0x4b, 0x03, 0x04])) {
    const loader = await makeZipLoader(file);
    if (format ? format === "cbz" : isComicBook(file)) {
      const { makeComicBook } = await import("./comic-book.js");
      return makeComicBook(loader, file);
    }
    if (
      format
        ? format === "fb2"
        : file.type === "application/x-zip-compressed-fb2" || hasExtension(file, ".fb2.zip", ".fbz")
    ) {
      const { makeFB2 } = await import("./fb2.js");
      const entry =
        loader.entries.find((entry) => entry.filename.toLowerCase().endsWith(".fb2")) ??
        loader.entries.find((entry) => !entry.filename.endsWith("/"));
      const blob = entry ? await loader.loadBlob(entry.filename) : null;
      if (!blob) throw new NotFoundError("No FictionBook document in archive");
      return makeFB2(blob);
    }
    const { EPUB } = await import("./epub.js");
    return new EPUB(loader).init();
  }
  if (await isPDF(file)) {
    const { makePDF } = await import("./pdf.js");
    return makePDF(file);
  }
  const { isMOBI, MOBI } = await import("./mobi.js");
  if (await isMOBI(file)) {
    const { unzlibSync } = await import("./vendor/fflate.js");
    return new MOBI({ unzlib: unzlibSync }).open(file);
  }
  if (format === "fb2" || file.type === "application/x-fictionbook+xml" || hasExtension(file, ".fb2")) {
    const { makeFB2 } = await import("./fb2.js");
    return makeFB2(file);
  }
  throw new UnsupportedTypeError("File type not supported");
};
