/**
 * Open Library responses as ReadAware book metadata. Pure: the plugin entry
 * fetches, these functions read what came back.
 *
 * Endpoints (https://openlibrary.org/developers/api):
 * - `/api/books?bibkeys=ISBN:…&format=json&jscmd=data` — one edition by ISBN;
 * - `/search.json?title=…&author=…` — the matching work, with readers' ratings;
 * - `/works/<id>.json` — the work's description;
 * - `/works/<id>/ratings.json` — the work's rating summary.
 *
 * Covers (https://openlibrary.org/dev/docs/api/covers) come from
 * `covers.openlibrary.org`, by ISBN or by a search result's cover id. Most
 * redirect twice: to `archive.org/download/…`, then to one of its numbered
 * storage hosts (`ia800505.us.archive.org`).
 */

export type Fields = Record<string, unknown>;

/** Book identity the host passes to a lookup (PluginMetadataBook). */
export type BookQuery = {
  title: string;
  authors: string[];
  identifiers: Array<{ scheme: string; value: string }>;
};

const SUBJECT_LIMIT = 12;

/** Catalogue bookkeeping that reads like a subject but describes no content. */
const NOT_A_SUBJECT = /^(nyt:|new york times|accessible book|protected daisy|in library|lending library|overdrive)/i;

export function isbnOf(book: BookQuery): string | null {
  const isbn = book.identifiers.find((identifier) => identifier.scheme === "isbn")?.value;
  return isbn && /^(\d{13}|\d{9}[\dX])$/.test(isbn) ? isbn : null;
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);

/** `"2020"`, `"March 3, 2020"`, `"2020-03-03"` → the most precise ISO prefix; null without a year. */
export function publicationDate(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  const iso = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(raw);
  if (iso) return iso.slice(1).filter(Boolean).join("-");
  const parsed = new Date(`${raw} UTC`);
  if (!Number.isNaN(parsed.getTime()) && /[a-z]/i.test(raw) && /\d{1,2},?\s+\d{4}/.test(raw))
    return parsed.toISOString().slice(0, 10);
  return /(?<!\d)(\d{4})(?!\d)/.exec(raw)?.[1] ?? null;
}

function subjects(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const names = values
    .map((value) => text(typeof value === "string" ? value : (value as { name?: unknown })?.name))
    .filter((name): name is string => name !== null && !NOT_A_SUBJECT.test(name));
  const seen = new Set<string>();
  return names
    .filter((name) => !seen.has(name.toLowerCase()) && Boolean(seen.add(name.toLowerCase())))
    .slice(0, SUBJECT_LIMIT);
}

/** An edition from `/api/books?…&jscmd=data`, keyed `ISBN:<isbn>`; null when Open Library has none. */
export function editionFields(response: unknown, isbn: string): { fields: Fields; editionKey: string | null } | null {
  const edition = (response as Record<string, Record<string, unknown> | undefined> | null)?.[`ISBN:${isbn}`];
  if (!edition) return null;
  const fields: Fields = {};
  const publisher = text((edition.publishers as Array<{ name?: unknown }> | undefined)?.[0]?.name);
  if (publisher) fields.publisher = publisher;
  const published = publicationDate(edition.publish_date);
  if (published) fields.published = published;
  const found = subjects(edition.subjects);
  if (found.length) fields.subjects = found;
  if (typeof edition.number_of_pages === "number" && edition.number_of_pages > 0)
    fields["open-library.pages"] = edition.number_of_pages;
  const key = text(edition.key);
  if (key) fields["open-library.url"] = `https://openlibrary.org${key}`;
  return { fields, editionKey: key };
}

/** The work an edition belongs to, from `/books/<id>.json`. */
export function workKeyOfEdition(response: unknown): string | null {
  return text((response as { works?: Array<{ key?: unknown }> } | null)?.works?.[0]?.key);
}

/** Lowercase words without accents; an apostrophe joins its word (`Beginner's` → `beginners`), as catalogues often drop it. */
const normalized = (value: string) =>
  value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/['’ʼ]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Where a title's main part ends: a subtitle's colon or dash, or a bracketed note. */
const TITLE_BREAK = /[:：—–]| - |[(（[【]/;
const BRACKETED = /[(（[【][^)）\]】]*[)）\]】]?/g;

/**
 * A title as written, split into its main part and its subtitle:
 * `Refactoring: Improving the Design of Existing Code` → `Refactoring` and
 * `Improving the Design of Existing Code`. A bracketed note (`Dune (Dune
 * Chronicles, Book 1)`) names a series or an edition, not a subtitle.
 */
export function titleParts(value: string): { main: string; subtitle: string | null } {
  const found = TITLE_BREAK.exec(value);
  if (!found) return { main: value.trim(), subtitle: null };
  const main = value.slice(0, found.index).trim();
  if (/[(（[【]/.test(found[0])) return { main, subtitle: null };
  const subtitle = value
    .slice(found.index + found[0].length)
    .replace(BRACKETED, " ")
    .trim();
  return { main, subtitle: subtitle || null };
}

/** A title without its subtitle or bracketed series note: `Dune (Dune Chronicles, Book 1)` → `dune`. */
export const mainTitle = (value: string) => normalized(titleParts(value).main);

/** Whether every word of `words`, in order, appears in `within`. */
function inOrder(words: string[], within: string[]): boolean {
  let at = 0;
  for (const word of words) {
    at = within.indexOf(word, at);
    if (at < 0) return false;
    at++;
  }
  return true;
}

/**
 * Whether the catalogue's title is a fuller form of the book's. It starts with
 * the book's first word and either goes on from the whole title ("Twelfth
 * Night, or What You Will", "Don Quijote de la Mancha") or ends with the
 * book's last word, with words added only in between ("Capital: A Critique of
 * Political Economy, Volume II" for "Capital Volume II"). Anything else names
 * more than this book: a collection that lists it among others ("A Song of Ice
 * and Fire (A Game of Thrones / A Clash of Kings / …)", "Collector's Edition,
 * the Hobbit, …, the Two Towers, the Return of the King") or a guide to it.
 */
function widens(words: string[], record: string[]): boolean {
  if (words.length < 2 || record.length < words.length || record[0] !== words[0]) return false;
  if (words.every((word, at) => record[at] === word)) return true;
  return record[record.length - 1] === words[words.length - 1] && inOrder(words.slice(1, -1), record.slice(1, -1));
}

/**
 * Whether two names are one person: one holds the other ("刘慈欣著" and
 * "刘慈欣", as names written without spaces are one word), or the shorter's
 * words are in order within the longer's ("Douglas R. Hofstadter").
 */
function sameName(one: string, other: string): boolean {
  if (one.includes(other) || other.includes(one)) return true;
  const [shorter, longer] = [one.split(" "), other.split(" ")].sort((a, b) => a.length - b.length) as [
    string[],
    string[],
  ];
  return inOrder(shorter, longer);
}

/**
 * Whether a record's subtitle fits the book's: a book without one fits any
 * record; a book with one needs a record whose subtitle agrees with it, the
 * shorter one's words in order within the longer.
 */
function subtitleFits(book: string | null, record: string | null): boolean {
  if (!book) return true;
  if (!record) return false;
  const [shorter, longer] = [book.split(" "), record.split(" ")].sort((a, b) => a.length - b.length) as [
    string[],
    string[],
  ];
  return inOrder(shorter, longer);
}

/** A subtitle's words, or null when there are none. */
const subtitleWords = (...parts: Array<string | null>) =>
  normalized(parts.filter((part): part is string => part !== null).join(" ")) || null;

/**
 * The first search result, if it is this book. Open Library keeps a subtitle
 * apart from the title (`doc.subtitle`), though some records fold it into the
 * title. The main titles are the same and the record's subtitle fits the
 * book's: "Capital: Volume II" is not "Capital: A Critique of Political
 * Economy, Vol. 3", and "The Lord of the Rings: The Two Towers" is not the
 * subtitle-less "The Lord of the Rings" that collects all three. Otherwise the
 * catalogue's title and subtitle widen a title of two or more words, its
 * bracketed note aside (see `widens`); a one-word title must match exactly, so
 * a sequel that starts with it is another book. When the book names authors,
 * one of them must be among the result's, middle names and initials aside. A
 * near miss is no answer.
 */
export function searchMatch(response: unknown, book: BookQuery): Record<string, unknown> | null {
  const doc = (response as { docs?: Array<Record<string, unknown>> } | null)?.docs?.[0];
  if (!doc) return null;
  const docTitle = text(doc.title) ?? "";
  const docSubtitle = text(doc.subtitle);
  const title = mainTitle(book.title);
  const found = mainTitle(docTitle);
  const sameBook =
    title === found &&
    subtitleFits(
      subtitleWords(titleParts(book.title).subtitle),
      subtitleWords(titleParts(docTitle).subtitle, docSubtitle),
    );
  const words = normalized(book.title.replace(BRACKETED, " ")).split(" ").filter(Boolean);
  const fuller = normalized(`${docTitle} ${docSubtitle ?? ""}`)
    .split(" ")
    .filter(Boolean);
  if (!title || (!sameBook && !widens(words, fuller))) return null;
  const authors = Array.isArray(doc.author_name)
    ? doc.author_name.map((name) => normalized(String(name))).filter(Boolean)
    : [];
  const wanted = book.authors.map(normalized).filter(Boolean);
  if (wanted.length && !wanted.some((name) => authors.some((other) => sameName(name, other)))) return null;
  return doc;
}

/** A matched work from `/search.json`: its readers' rating, page count, first year and subjects. */
export function workFields(doc: Record<string, unknown>): Fields {
  const fields: Fields = {};
  if (typeof doc.ratings_average === "number" && typeof doc.ratings_count === "number" && doc.ratings_count > 0) {
    fields["open-library.rating"] = Math.round(doc.ratings_average * 100) / 100;
    fields["open-library.ratingCount"] = doc.ratings_count;
  }
  if (typeof doc.number_of_pages_median === "number" && doc.number_of_pages_median > 0)
    fields["open-library.pages"] = doc.number_of_pages_median;
  if (typeof doc.first_publish_year === "number")
    fields["open-library.firstPublished"] = String(doc.first_publish_year);
  const found = subjects(doc.subject);
  if (found.length) fields.subjects = found;
  const key = text(doc.key);
  if (key) fields["open-library.url"] = `https://openlibrary.org${key}`;
  return fields;
}

/** A work's description from `/works/<id>.json`: plain text, or `{ value }`. */
export function workDescription(response: unknown): string | null {
  const description = (response as { description?: unknown } | null)?.description;
  const raw = text(typeof description === "string" ? description : (description as { value?: unknown })?.value);
  // Open Library appends source lines and markdown links; the prose before them is the description.
  return raw?.split(/\n-{3,}\n|\n\(\[source\]/)[0]?.trim() || null;
}

/** A work's rating summary from `/works/<id>/ratings.json`. */
export function workRating(response: unknown): Fields {
  const summary = (response as { summary?: { average?: unknown; count?: unknown } } | null)?.summary;
  if (typeof summary?.average !== "number" || typeof summary.count !== "number" || summary.count <= 0) return {};
  return {
    "open-library.rating": Math.round(summary.average * 100) / 100,
    "open-library.ratingCount": summary.count,
  };
}

export const COVERS_ORIGIN = "https://covers.openlibrary.org";

/** The large cover for an ISBN or a cover id; `default=false` makes a missing cover a 404, not a placeholder. */
export function coverUrl(key: { isbn: string } | { id: number }): string {
  const path = "isbn" in key ? `isbn/${key.isbn}` : `id/${key.id}`;
  return `${COVERS_ORIGIN}/b/${path}-L.jpg?default=false`;
}

/** A matched search result's cover id (`cover_i`); Open Library uses -1 and absence for none. */
export function coverIdOf(doc: Record<string, unknown>): number | null {
  return typeof doc.cover_i === "number" && Number.isSafeInteger(doc.cover_i) && doc.cover_i > 0 ? doc.cover_i : null;
}
