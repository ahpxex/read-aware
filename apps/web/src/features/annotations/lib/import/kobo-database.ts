/**
 * A Kobo e-reader's `KoboReader.sqlite`, read natively
 * (`annotations_read_kobo`, crates/store `kobo_annotations`) and shaped here
 * like the other sources.
 */
import { decodeName } from "@foliate/escapes";
import { invoke } from "@/platform/ipc";
import { parseKoboDate } from "./device-dates";
import { noSkips, type ImportedAnnotation, type ImportedSource } from "./imported-annotations";

export type KoboExport = {
  books: Array<{
    volumeId: string;
    title: string | null;
    author: string | null;
    annotations: Array<{
      text: string;
      note: string | null;
      created: string | null;
      contentId: string;
      position: number | null;
    }>;
  }>;
  bookmarks: number;
};

/**
 * The document a chapter's ContentID names inside its book: a sideloaded
 * EPUB's reads `<volume>#(<n>)OEBPS/ch1.xhtml`, a kepub's `<volume>!OEBPS!ch1.xhtml`.
 */
export function koboDocumentHref(volumeId: string, contentId: string): string | undefined {
  let rest = contentId.startsWith(volumeId) ? contentId.slice(volumeId.length) : contentId.replace(/^[^!#]*/, "");
  rest = rest
    .replace(/^#\(\d+\)/, "")
    .replace(/^!+/, "")
    .replace(/!/g, "/");
  rest = rest.replace(/#.*$/, "");
  return rest && /\.x?html?$/i.test(rest) ? rest : undefined;
}

/** A sideloaded book's volume is its file: its name stands in for a missing title. */
const fileTitle = (volumeId: string) =>
  decodeName(volumeId.split(/[\\/]/).at(-1) ?? "")
    .replace(/(\.kepub)?\.[^.]+$/i, "")
    .trim();

export function koboSource(exported: KoboExport): ImportedSource {
  const skipped = noSkips();
  skipped.bookmarks = exported.bookmarks;
  return {
    kind: "kobo",
    skipped,
    books: exported.books.map((book) => ({
      title: book.title ?? (book.volumeId.startsWith("file:") ? fileTitle(book.volumeId) : ""),
      authors: book.author ? [book.author] : [],
      annotations: book.annotations.map((entry): ImportedAnnotation => {
        const createdAt = entry.created ? parseKoboDate(entry.created) : undefined;
        const href = koboDocumentHref(book.volumeId, entry.contentId);
        return {
          kind: entry.note ? "note" : "highlight",
          quote: entry.text,
          ...(entry.note ? { body: entry.note } : {}),
          ...(createdAt ? { createdAt } : {}),
          ...(entry.position !== null ? { position: entry.position } : {}),
          ...(href ? { section: { href } } : {}),
        };
      }),
    })),
  };
}

export async function readKoboDatabase(resourceId: string): Promise<ImportedSource> {
  return koboSource(await invoke<KoboExport>("annotations_read_kobo", { resourceId }));
}

/** SQLite's file header. */
export const looksLikeSqlite = (bytes: Uint8Array) =>
  new TextDecoder().decode(bytes.subarray(0, 16)) === "SQLite format 3\u0000";
