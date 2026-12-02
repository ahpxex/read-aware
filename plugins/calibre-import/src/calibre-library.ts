/**
 * A Calibre library as its own database records it. Calibre keeps the
 * authoritative metadata in `metadata.db` at the library's root; the
 * `metadata.opf` beside each book is a backup Calibre rewrites later, in the
 * background, so it can lag behind edits — it is not read here.
 */
import { htmlToText } from "./html-text";
import { openSqlite, SqliteFormatError, type SqliteRow, type SqliteValue } from "./sqlite";

export type CalibreFormat = {
  /** Calibre's upper-case format name: EPUB, AZW3, PDF… */
  format: string;
  /** The file's path relative to the library root. */
  path: string;
  size: number;
};

export type CalibreIdentifier = { scheme: string; value: string };

export type CalibreBook = {
  id: number;
  /** Calibre's stable identity for the book; null in libraries that never assigned one. */
  uuid: string | null;
  title: string;
  authors: string[];
  authorSort: string | null;
  /** The book's folder relative to the library root. */
  folder: string;
  formats: CalibreFormat[];
  /** The library's cover.jpg for the book, relative to the root; null when Calibre has none. */
  cover: string | null;
  series: string | null;
  seriesIndex: number | null;
  tags: string[];
  /** Stars, 0.5 to 5 in halves; null when unrated. */
  rating: number | null;
  publisher: string | null;
  /** YYYY-MM-DD in local time, as Calibre shows it; null when Calibre has no date. */
  published: string | null;
  /** BCP 47 tags, in Calibre's order. */
  languages: string[];
  identifiers: CalibreIdentifier[];
  description: string | null;
};

export type CalibreLibrary = {
  books: CalibreBook[];
  /** The names of the library's custom columns, which are not imported. */
  customColumns: string[];
};

export class CalibreLibraryError extends Error {
  constructor(
    readonly code: "calibre/not-a-library" | "calibre/unreadable-database",
    message: string,
  ) {
    super(message);
  }
}

const text = (value: SqliteValue | undefined): string | null => {
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};
const integer = (value: SqliteValue | undefined): number | null =>
  typeof value === "number" && Number.isInteger(value) ? value : null;

/** book id → the rows linking it, in link-table order (which is Calibre's display order for authors). */
function linksByBook(rows: SqliteRow[], column: string): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const row of rows) {
    const book = integer(row.book);
    const target = integer(row[column]);
    if (book === null || target === null) continue;
    const list = out.get(book) ?? [];
    list.push(target);
    out.set(book, list);
  }
  return out;
}

function namesById(rows: SqliteRow[], column = "name"): Map<number, string> {
  const out = new Map<number, string>();
  for (const row of rows) {
    const id = integer(row.id);
    const name = text(row[column]);
    if (id !== null && name !== null) out.set(id, name);
  }
  return out;
}

/**
 * Calibre stores a date as the UTC instant of its local time (a book published
 * on 5 October entered in UTC+8 is "2014-10-04 16:00:00+00:00"), and marks "no
 * date" with the year 101. The reader's local calendar date is what Calibre
 * showed them.
 */
export function calibreDate(value: SqliteValue | undefined): string | null {
  const raw = text(value);
  if (!raw) return null;
  const date = new Date(raw.replace(" ", "T"));
  if (Number.isNaN(date.getTime()) || date.getFullYear() <= 101) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Calibre's ISO 639 code as a BCP 47 tag ("zho" → "zh"); null for "undetermined"-style codes. */
export function languageTag(code: string): string | null {
  const lower = code.trim().toLowerCase();
  if (!lower || ["und", "mul", "zxx", "mis"].includes(lower)) return null;
  try {
    return Intl.getCanonicalLocales(lower)[0] ?? null;
  } catch {
    // Not a well-formed language subtag; Calibre never writes one, but an edited database might.
    return null;
  }
}

/** Stars from Calibre's 0–10 scale (two per star); 0 is "unrated". */
export function stars(rating: number | null): number | null {
  if (rating === null || rating <= 0) return null;
  return Math.min(5, Math.round(rating) / 2);
}

function rowsOf(db: ReturnType<typeof openSqlite>, table: string): SqliteRow[] {
  return db.columns(table) ? db.rows(table) : [];
}

/** Read a Calibre library's database. Throws CalibreLibraryError when the bytes are no Calibre database. */
export function readCalibreLibrary(bytes: Uint8Array): CalibreLibrary {
  let db: ReturnType<typeof openSqlite>;
  try {
    db = openSqlite(bytes);
  } catch (error) {
    if (error instanceof SqliteFormatError) throw new CalibreLibraryError("calibre/unreadable-database", error.message);
    throw error;
  }
  const bookColumns = db.columns("books");
  if (!bookColumns?.includes("path") || !db.columns("data") || !db.columns("books_authors_link"))
    throw new CalibreLibraryError("calibre/not-a-library", "The database has no Calibre book tables");

  try {
    const authors = namesById(rowsOf(db, "authors"));
    const tags = namesById(rowsOf(db, "tags"));
    const series = namesById(rowsOf(db, "series"));
    const publishers = namesById(rowsOf(db, "publishers"));
    const languages = namesById(rowsOf(db, "languages"), "lang_code");
    const ratings = new Map<number, number>();
    for (const row of rowsOf(db, "ratings")) {
      const id = integer(row.id);
      if (id !== null && typeof row.rating === "number") ratings.set(id, row.rating);
    }
    const bookAuthors = linksByBook(rowsOf(db, "books_authors_link"), "author");
    const bookTags = linksByBook(rowsOf(db, "books_tags_link"), "tag");
    const bookSeries = linksByBook(rowsOf(db, "books_series_link"), "series");
    const bookPublishers = linksByBook(rowsOf(db, "books_publishers_link"), "publisher");
    const bookRatings = linksByBook(rowsOf(db, "books_ratings_link"), "rating");
    const languageRows = rowsOf(db, "books_languages_link")
      .slice()
      .sort((a, b) => (integer(a.item_order) ?? 0) - (integer(b.item_order) ?? 0));
    const bookLanguages = linksByBook(languageRows, "lang_code");

    const identifiers = new Map<number, CalibreIdentifier[]>();
    for (const row of rowsOf(db, "identifiers")) {
      const book = integer(row.book);
      const scheme = text(row.type);
      const value = text(row.val);
      if (book === null || !scheme || !value) continue;
      const list = identifiers.get(book) ?? [];
      list.push({ scheme: scheme.toLowerCase(), value });
      identifiers.set(book, list);
    }
    const comments = new Map<number, string>();
    for (const row of rowsOf(db, "comments")) {
      const book = integer(row.book);
      const body = typeof row.text === "string" ? htmlToText(row.text) : "";
      if (book !== null && body) comments.set(book, body);
    }
    const formats = new Map<number, Array<{ format: string; name: string; size: number }>>();
    for (const row of db.rows("data")) {
      const book = integer(row.book);
      const format = text(row.format);
      const name = text(row.name);
      if (book === null || !format || !name) continue;
      const list = formats.get(book) ?? [];
      list.push({ format: format.toUpperCase(), name, size: integer(row.uncompressed_size) ?? 0 });
      formats.set(book, list);
    }

    const books: CalibreBook[] = [];
    for (const row of db.rows("books")) {
      const id = integer(row.id);
      const folder = text(row.path);
      if (id === null || !folder) continue;
      const first = <T>(map: Map<number, number[]>, names: Map<number, T>): T | null => {
        const target = map.get(id)?.[0];
        return target === undefined ? null : (names.get(target) ?? null);
      };
      const seriesName = first(bookSeries, series);
      const ratingTarget = bookRatings.get(id)?.[0];
      books.push({
        id,
        uuid: text(row.uuid),
        title: text(row.title) ?? "Unknown",
        authors: (bookAuthors.get(id) ?? []).flatMap((author) => authors.get(author) ?? []),
        authorSort: text(row.author_sort),
        folder,
        formats: (formats.get(id) ?? []).map((entry) => ({
          format: entry.format,
          path: `${folder}/${entry.name}.${entry.format.toLowerCase()}`,
          size: entry.size,
        })),
        cover: row.has_cover ? `${folder}/cover.jpg` : null,
        series: seriesName,
        seriesIndex: seriesName && typeof row.series_index === "number" ? row.series_index : null,
        tags: (bookTags.get(id) ?? []).flatMap((tag) => tags.get(tag) ?? []),
        rating: stars(ratingTarget === undefined ? null : (ratings.get(ratingTarget) ?? null)),
        publisher: first(bookPublishers, publishers),
        published: calibreDate(row.pubdate),
        languages: (bookLanguages.get(id) ?? []).flatMap((language) => {
          const tag = languageTag(languages.get(language) ?? "");
          return tag ? [tag] : [];
        }),
        identifiers: identifiers.get(id) ?? [],
        description: comments.get(id) ?? null,
      });
    }

    const customColumns = rowsOf(db, "custom_columns")
      .filter((row) => !row.mark_for_delete)
      .flatMap((row) => text(row.name) ?? []);
    return { books, customColumns };
  } catch (error) {
    if (error instanceof SqliteFormatError) throw new CalibreLibraryError("calibre/unreadable-database", error.message);
    throw error;
  }
}
