/**
 * Bringing a Calibre library into ReadAware: one readable file per Calibre
 * book, then the metadata the reader curated in Calibre, then the cover.
 *
 * Books this run adds take Calibre's values (they are what the reader chose
 * there). Books ReadAware already had — the same file imported before by hand —
 * only gain what they lack: a value the reader set in ReadAware is never
 * replaced. A book imported by an earlier run is skipped, so a run cut short
 * (closed app, expired folder grant, cancel) resumes where it stopped.
 */
import type { PluginBook, PluginContext } from "@read-aware/plugin-types";
import { TAG_MAX_CHARS, TAGS_PER_BOOK } from "./limits";
import { readCalibreLibrary, type CalibreBook, type CalibreFormat, type CalibreLibrary } from "./calibre-library";

type Resources = PluginContext["services"]["resources"];
type LibraryQueries = NonNullable<PluginContext["domains"]["library"]>["queries"]["books"];
type ResourceRef = Awaited<ReturnType<Resources["openDirectoryFile"]>>;
type BookFormatCapability = Awaited<ReturnType<LibraryQueries["listFormats"]>>[number];
type BookMetadataRecord = NonNullable<Awaited<ReturnType<LibraryQueries["getMetadata"]>>>;

/** The host calls the importer needs, narrowed so tests can stand in for the host. */
export type ImportPort = {
  openDirectoryFile(id: string, relativePath: string): Promise<ResourceRef>;
  read(id: string, offset: number, length: number): Promise<{ data: ArrayBuffer; nextOffset: number; eof: boolean }>;
  release(id: string): Promise<void>;
  listFormats(): Promise<BookFormatCapability[]>;
  getBook(bookId: string): Promise<PluginBook | null>;
  getMetadata(bookId: string): Promise<BookMetadataRecord | null>;
  importResource(id: string): Promise<{ status: "imported" | "duplicate"; book: PluginBook }>;
  editTitle(bookId: string, title: string): Promise<void>;
  editFields(bookId: string, fields: Record<string, unknown>): Promise<void>;
  addTags(bookId: string, tags: string[]): Promise<void>;
  rate(bookId: string, rating: number): Promise<void>;
  chooseCover(bookId: string, resourceId: string): Promise<void>;
  /** The ReadAware book an earlier run made of this Calibre book, if any. */
  recall(key: string): Promise<string | null>;
  remember(key: string, bookId: string): Promise<void>;
  now(): number;
};

export type ImportProblem = { title: string; code: string };
export type SkippedFormats = { title: string; formats: string[] };

export type ImportState =
  | { phase: "reading" }
  | {
      phase: "importing" | "done" | "cancelled" | "expired";
      total: number;
      /** Calibre books handled so far, whatever the outcome. */
      handled: number;
      current: string | null;
      imported: number;
      /** Already in ReadAware before this run (imported by hand). */
      existing: number;
      /** Imported by an earlier run of this plugin. */
      previously: number;
      /** Books that were not imported. */
      failed: ImportProblem[];
      /** Imported books whose metadata, tags, rating or cover did not all come over. */
      incomplete: ImportProblem[];
      /** Books with no format ReadAware reads. */
      unreadable: SkippedFormats[];
      /** Extra formats of imported books that were left in Calibre. */
      otherFormats: SkippedFormats[];
      customColumns: string[];
    }
  | { phase: "failed"; code: string };

/** Order of preference among the formats one Calibre book has: reflowable and richest first. */
const PREFERENCE = [
  "epub",
  "azw3",
  "mobi",
  "fb2",
  "pdf",
  "cbz",
  "cbr",
  "cb7",
  "cbt",
  "docx",
  "odt",
  "rtf",
  "md",
  "html",
  "txt",
];

const RESOURCE_CHUNK = 1024 * 1024;

const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code ? code : "internal";
};

/** The format to import and the ones left behind; null when ReadAware reads none of them. */
export function chooseFormat(
  formats: CalibreFormat[],
  capabilities: BookFormatCapability[],
): { chosen: CalibreFormat; others: CalibreFormat[] } | null {
  const formatOf = (entry: CalibreFormat) => {
    const extension = entry.path.slice(entry.path.lastIndexOf(".") + 1).toLowerCase();
    return capabilities.find((capability) => capability.extensions.includes(extension))?.format ?? null;
  };
  const ranked = formats
    .map((entry) => ({ entry, format: formatOf(entry) }))
    .filter((item): item is { entry: CalibreFormat; format: NonNullable<ReturnType<typeof formatOf>> } =>
      Boolean(item.format),
    )
    .sort((a, b) => rank(a.format) - rank(b.format));
  const chosen = ranked[0]?.entry;
  if (!chosen) return null;
  return { chosen, others: formats.filter((entry) => entry !== chosen) };
}

const rank = (format: string) => {
  const at = PREFERENCE.indexOf(format);
  return at < 0 ? PREFERENCE.length : at;
};

const codePoints = (text: string, max: number) => {
  const points = Array.from(text);
  return points.length > max ? points.slice(0, max).join("").trimEnd() : text;
};

const ISBN = /^(\d{9}[\dX]|\d{13})$/;

/** Calibre's values as standard metadata fields, already within the host's limits. */
export function calibreFields(book: CalibreBook): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  const authors = book.authors.map((name) => codePoints(name, 500)).filter(Boolean);
  if (authors.length) fields.authors = authors;
  if (book.authorSort) fields.authorSort = codePoints(book.authorSort, 2000);
  if (book.series) {
    fields.series = codePoints(book.series, 2000);
    if (book.seriesIndex !== null && book.seriesIndex >= 0) fields.seriesIndex = book.seriesIndex;
  }
  if (book.publisher) fields.publisher = codePoints(book.publisher, 2000);
  if (book.published) fields.published = book.published;
  if (book.languages[0]) fields.language = book.languages[0];
  const identifiers = book.identifiers.flatMap(({ scheme, value }) => {
    const key = scheme.slice(0, 32);
    if (key !== "isbn") return [{ scheme: key, value: codePoints(value, 200) }];
    const bare = value
      .replace(/^(urn:isbn:|isbn:?)/i, "")
      .replace(/[\s‐‑-]/g, "")
      .toUpperCase();
    // An identifier the host would refuse as no ISBN is left behind rather than failing the book.
    return ISBN.test(bare) ? [{ scheme: "isbn", value: bare }] : [];
  });
  if (identifiers.length) fields.identifiers = identifiers;
  if (book.description) fields.description = codePoints(book.description, 20000);
  return fields;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isEmpty = (value: unknown) =>
  value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

/**
 * The fields worth writing: on a book this run added, every Calibre value that
 * differs from what the file gave; on a book ReadAware had, only those the
 * book lacks and the reader never set.
 */
export function fieldsToWrite(
  wanted: Record<string, unknown>,
  record: BookMetadataRecord | null,
  added: boolean,
): Record<string, unknown> {
  const resolved = new Map((record?.fields ?? []).map((field) => [field.field, field]));
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(wanted)) {
    const current = resolved.get(key);
    if (added) {
      if (!current || !same(current.value, value)) out[key] = value;
    } else if (!current || (current.source !== "user" && isEmpty(current.value))) {
      out[key] = value;
    }
  }
  return out;
}

/** A file in the picked folder, or `null` when there is none by that name. */
async function openIfPresent(port: ImportPort, directoryId: string, name: string): Promise<ResourceRef | null> {
  try {
    return await port.openDirectoryFile(directoryId, name);
  } catch (error) {
    if (codeOf(error) === "fs/not-found") return null;
    throw error;
  }
}

/**
 * Calibre's database, read from the folder the reader picked. The two files are
 * opened by name rather than found by listing the folder: a Calibre library root
 * holds one folder per author, and a directory listing is bounded (5000
 * entries), so large libraries were refused before anything was read.
 */
export async function loadLibrary(port: ImportPort, directoryId: string): Promise<CalibreLibrary> {
  // A rollback journal beside the database means Calibre is in the middle of writing it.
  const journal = await openIfPresent(port, directoryId, "metadata.db-journal");
  if (journal) {
    await port.release(journal.id);
    throw Object.assign(new Error("Calibre is writing to the library"), { code: "calibre/library-busy" });
  }
  const ref = await openIfPresent(port, directoryId, "metadata.db");
  if (!ref) throw Object.assign(new Error("No metadata.db"), { code: "calibre/not-a-library" });
  try {
    const bytes = new Uint8Array(ref.size);
    let offset = 0;
    while (offset < ref.size) {
      const chunk = await port.read(ref.id, offset, Math.min(RESOURCE_CHUNK, ref.size - offset));
      bytes.set(new Uint8Array(chunk.data), offset);
      offset = chunk.nextOffset;
      if (chunk.eof) break;
    }
    return readCalibreLibrary(offset === ref.size ? bytes : bytes.subarray(0, offset));
  } finally {
    await port.release(ref.id);
  }
}

const memoryKey = (book: CalibreBook) => `book:${book.uuid ?? `id-${book.id}`}`;

export type ImportRun = {
  directory: { id: string; expiresAt: number };
  signal: AbortSignal;
  onState(state: ImportState): void;
};

/** Import every book of the picked Calibre library, reporting progress as it goes. */
export async function importLibrary(port: ImportPort, run: ImportRun): Promise<ImportState> {
  run.onState({ phase: "reading" });
  let library: CalibreLibrary;
  let capabilities: BookFormatCapability[];
  try {
    [library, capabilities] = await Promise.all([loadLibrary(port, run.directory.id), port.listFormats()]);
  } catch (error) {
    const failed: ImportState = { phase: "failed", code: codeOf(error) };
    run.onState(failed);
    return failed;
  }

  const state = {
    phase: "importing" as ImportState["phase"],
    total: library.books.length,
    handled: 0,
    current: null as string | null,
    imported: 0,
    existing: 0,
    previously: 0,
    failed: [] as ImportProblem[],
    incomplete: [] as ImportProblem[],
    unreadable: [] as SkippedFormats[],
    otherFormats: [] as SkippedFormats[],
    customColumns: library.customColumns,
  };
  const publish = () => run.onState({ ...state, phase: state.phase as "importing" } as ImportState);
  publish();

  for (const book of library.books) {
    if (run.signal.aborted) {
      state.phase = "cancelled";
      break;
    }
    if (port.now() >= run.directory.expiresAt) {
      state.phase = "expired";
      break;
    }
    state.current = book.title;
    publish();
    try {
      await importOne(port, run.directory.id, book, capabilities, state);
    } catch (error) {
      state.failed.push({ title: book.title, code: codeOf(error) });
    }
    state.handled++;
  }
  if (state.phase === "importing") state.phase = "done";
  state.current = null;
  const final = { ...state } as ImportState;
  run.onState(final);
  return final;
}

type Tally = {
  imported: number;
  existing: number;
  previously: number;
  incomplete: ImportProblem[];
  unreadable: SkippedFormats[];
  otherFormats: SkippedFormats[];
};

/** Calibre's tags that ReadAware can hold: 1 to 64 characters each, at most `room` of them. */
export function acceptableTags(tags: string[], room: number): { kept: string[]; dropped: number } {
  const valid = tags.filter((tag) => {
    const length = Array.from(tag.normalize("NFC").trim().split(/\s+/u).join(" ")).length;
    return length >= 1 && length <= TAG_MAX_CHARS;
  });
  const kept = valid.slice(0, Math.max(0, room));
  return { kept, dropped: tags.length - kept.length };
}

async function importOne(
  port: ImportPort,
  directoryId: string,
  book: CalibreBook,
  capabilities: BookFormatCapability[],
  tally: Tally,
): Promise<void> {
  const key = memoryKey(book);
  const known = await port.recall(key);
  if (known && (await port.getBook(known))) {
    tally.previously++;
    return;
  }
  const choice = chooseFormat(book.formats, capabilities);
  if (!choice) {
    tally.unreadable.push({ title: book.title, formats: book.formats.map((entry) => entry.format) });
    return;
  }

  const file = await port.openDirectoryFile(directoryId, choice.chosen.path);
  let receipt: Awaited<ReturnType<ImportPort["importResource"]>>;
  try {
    receipt = await port.importResource(file.id);
  } finally {
    await port.release(file.id);
  }
  const bookId = receipt.book.id;
  const added = receipt.status === "imported";
  // Remember the book before decorating it: a failure below must not import the file twice.
  await port.remember(key, bookId);
  if (added) tally.imported++;
  else tally.existing++;
  if (choice.others.length)
    tally.otherFormats.push({ title: book.title, formats: choice.others.map((entry) => entry.format) });

  // The book is in the library now; what follows carries Calibre's curation onto it,
  // and a part that fails is reported without undoing the rest.
  const problems: string[] = [];
  const attempt = async (step: () => Promise<void>) => {
    try {
      await step();
    } catch (error) {
      problems.push(codeOf(error));
    }
  };
  if (added && book.title !== receipt.book.title)
    await attempt(() => port.editTitle(bookId, codePoints(book.title, 2000)));
  await attempt(async () => {
    const fields = fieldsToWrite(calibreFields(book), await port.getMetadata(bookId), added);
    if (Object.keys(fields).length) await port.editFields(bookId, fields);
  });
  const tags = acceptableTags(book.tags, TAGS_PER_BOOK - (receipt.book.tags?.length ?? 0));
  if (tags.kept.length) await attempt(() => port.addTags(bookId, tags.kept));
  if (tags.dropped) problems.push("library/invalid-tag");
  if (book.rating !== null && (added || receipt.book.rating === undefined))
    await attempt(() => port.rate(bookId, book.rating!));
  if (added && book.cover)
    await attempt(async () => {
      const cover = await port.openDirectoryFile(directoryId, book.cover!);
      try {
        await port.chooseCover(bookId, cover.id);
      } finally {
        await port.release(cover.id);
      }
    });
  if (problems.length) tally.incomplete.push({ title: book.title, code: problems[0]! });
}
