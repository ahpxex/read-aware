/**
 * One entry point for turning a stored book file into a foliate book.
 *
 * Most formats are the vendored engine's job. Plain text, single-file HTML and
 * the word-processor and markup documents (DOCX, ODT, RTF, Markdown) are not:
 * the engine has no loader for them, so the app assembles an equivalent book
 * object (see `document-book.ts`). Comic archives other than ZIP (RAR, 7z,
 * tar) are read through libarchive. Both the reader and the background text
 * extractor go through here so the two never disagree about how a file is read.
 */
import { bookFileFormat } from "@/features/library/lib/import-format";
import type { BookFormat } from "@/features/library/lib/library-types";
import { createLogger } from "@/platform/logger";
import type { FoliateBook } from "./foliate-engine";
import { makeFoliateBook, readPalmDocText } from "./foliate-engine";
import type { BookFileSource, StoredBookSource } from "./reader-types";
import type { ConvertedDocument } from "./document-book";
import { buildHtmlFoliateBook, buildPlainTextFoliateBook } from "./text-book";

const log = createLogger("reader");

/** Converters for the documents assembled app-side, loaded only for a book that needs one. */
const DOCUMENT_CONVERTERS: Partial<Record<BookFormat, () => Promise<(bytes: Uint8Array) => ConvertedDocument>>> = {
  docx: async () => (await import("./docx-document")).convertDocx,
  odt: async () => (await import("./odt-document")).convertOdt,
  rtf: async () => (await import("./rtf-document")).convertRtf,
  md: async () => (await import("./markdown-document")).convertMarkdown,
};

export async function parseBookFile(source: StoredBookSource): Promise<FoliateBook> {
  if (!("entries" in source || "recordLengths" in source)) return parseFile(source, await bookFileFormat(source));
  // A container the shell opened is the engine's to read: there is no file here to sniff.
  try {
    return await makeFoliateBook(source);
  } catch (error) {
    const book = await parseByContent(source).catch((cause: unknown) => {
      log.warn("Reading the book by its content failed too", cause);
      return null;
    });
    if (book) return book;
    throw error;
  }
}

/**
 * A book on the shelf as something it is not: it was imported when a file's
 * name alone said what it was. Null when the file is what it was opened as.
 */
async function parseByContent(source: Exclude<StoredBookSource, BookFileSource>): Promise<FoliateBook | null> {
  const file = await source.wholeFile?.();
  if (!file) return null;
  const format = await bookFileFormat(file);
  if (format === "mobi" || format === "azw3") {
    // One of these with no more than text in it is not the engine's.
    if (!("recordLengths" in source) || (await readPalmDocText(file))) return parseFile(file, format);
    return null;
  }
  const opened = "recordLengths" in source ? null : source.type === "application/vnd.comicbook+zip" ? "cbz" : "epub";
  return format === opened ? null : parseFile(file, format);
}

async function parseFile(file: BookFileSource, format: BookFormat | null): Promise<FoliateBook> {
  const bytes = async () => new Uint8Array(await file.arrayBuffer());
  const converter = format && DOCUMENT_CONVERTERS[format];
  if (converter) {
    const [convert, { buildDocumentFoliateBook }] = await Promise.all([converter(), import("./document-book")]);
    return buildDocumentFoliateBook(convert(await bytes()));
  }
  switch (format) {
    case "html":
      return buildHtmlFoliateBook(await bytes(), file.name ?? "");
    case "txt":
      return buildPlainTextFoliateBook(await bytes(), file.name ?? "");
    case "cbr":
    case "cb7":
    case "cbt": {
      // The archive decoder is a ~1 MB WASM asset; load it only for a comic that
      // actually needs it.
      const { buildComicArchiveBook } = await import("./comic-archive");
      const source =
        file instanceof File ? file : new File([await file.arrayBuffer()], file.name ?? "comic", { type: file.type });
      return buildComicArchiveBook(source);
    }
    case "mobi": {
      const text = await readPalmDocText(file);
      if (text) return buildPlainTextFoliateBook(text, file.name ?? "");
      return makeFoliateBook(file);
    }
    case "epub":
    case "cbz":
    case "fb2":
      return makeFoliateBook(file, format);
    default:
      return makeFoliateBook(file);
  }
}
