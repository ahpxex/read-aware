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
import type { FoliateBook } from "./foliate-engine";
import { makeFoliateBook } from "./foliate-engine";
import type { BookFileSource, StoredBookSource } from "./reader-types";
import type { ConvertedDocument } from "./document-book";
import { buildHtmlFoliateBook, buildPlainTextFoliateBook } from "./text-book";

const TEXT_EXTENSIONS = [".txt", ".text"];
const HTML_EXTENSIONS = [".html", ".htm", ".xhtml"];
const MARKDOWN_EXTENSIONS = [".md", ".markdown"];
const COMIC_ARCHIVE_EXTENSIONS = [".cbr", ".cb7", ".cbt"];

/** Converters for the documents assembled app-side, loaded only for a book that needs one. */
const DOCUMENT_CONVERTERS: Array<{
  matches: (name: string, type: string) => boolean;
  load: () => Promise<(bytes: Uint8Array) => ConvertedDocument>;
}> = [
  {
    matches: (name, type) =>
      name.endsWith(".docx") || type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    load: async () => (await import("./docx-document")).convertDocx,
  },
  {
    matches: (name, type) => name.endsWith(".odt") || type === "application/vnd.oasis.opendocument.text",
    load: async () => (await import("./odt-document")).convertOdt,
  },
  {
    matches: (name, type) => name.endsWith(".rtf") || type === "application/rtf" || type === "text/rtf",
    load: async () => (await import("./rtf-document")).convertRtf,
  },
  {
    matches: (name, type) => MARKDOWN_EXTENSIONS.some((ext) => name.endsWith(ext)) || type === "text/markdown",
    load: async () => (await import("./markdown-document")).convertMarkdown,
  },
];

export async function parseBookFile(file: StoredBookSource): Promise<FoliateBook> {
  // A container the shell opened is the engine's to read: there is no file here to sniff.
  if ("entries" in file || "recordLengths" in file) return makeFoliateBook(file);
  const name = (file.name ?? "").toLowerCase();
  const type = file.type;

  const converter = DOCUMENT_CONVERTERS.find((candidate) => candidate.matches(name, type));
  if (converter) {
    const [convert, { buildDocumentFoliateBook }] = await Promise.all([converter.load(), import("./document-book")]);
    const bytes = new Uint8Array(await file.arrayBuffer());
    return buildDocumentFoliateBook(convert(bytes), file.name ?? "");
  }
  if (HTML_EXTENSIONS.some((ext) => name.endsWith(ext)) || type === "text/html") {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return buildHtmlFoliateBook(bytes, file.name ?? "");
  }
  if (TEXT_EXTENSIONS.some((ext) => name.endsWith(ext)) || type === "text/plain") {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return buildPlainTextFoliateBook(bytes, file.name ?? "");
  }
  if (COMIC_ARCHIVE_EXTENSIONS.some((ext) => name.endsWith(ext)) || (await isLibarchiveComic(file))) {
    // The archive decoder is a ~1 MB WASM asset; load it only for a comic that
    // actually needs it.
    const { buildComicArchiveBook } = await import("./comic-archive");
    const source =
      file instanceof File ? file : new File([await file.arrayBuffer()], file.name ?? "comic", { type: file.type });
    return buildComicArchiveBook(source);
  }
  return makeFoliateBook(file);
}

const startsWith = (head: Uint8Array, offset: number, signature: readonly number[]) =>
  signature.every((byte, index) => head[offset + index] === byte);

/**
 * A comic archive in a container only libarchive reads: RAR (`Rar!\x1a\x07`,
 * shared by RAR 4 and 5), 7z (`7z\xbc\xaf\x27\x1c`) or POSIX tar (`ustar` at 257).
 */
async function isLibarchiveComic(file: BookFileSource): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, 263).arrayBuffer());
  return (
    startsWith(head, 0, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07]) ||
    startsWith(head, 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]) ||
    startsWith(head, 257, [0x75, 0x73, 0x74, 0x61, 0x72])
  );
}
