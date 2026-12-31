/**
 * Book metadata by source, tags and the user's rating — the shared contract
 * of docs/features/book-metadata.md. The native projector
 * (crates/store/src/storage/book_metadata.rs) applies the same rules.
 */
import { AppError } from "./errors";
import type { Id } from "./entities";

/** The extractor generation `book.metadataExtracted` records; mirrors `METADATA_EXTRACTOR_VERSION` in Rust. */
export const METADATA_EXTRACTOR_VERSION = 3;

/** Standard descriptive field keys. Published keys never change. */
export const CORE_METADATA_FIELDS = [
  "subtitle",
  "authors",
  "authorSort",
  "contributors",
  "series",
  "seriesIndex",
  "description",
  "publisher",
  "published",
  "language",
  "identifiers",
  "subjects",
] as const;

export type CoreMetadataField = (typeof CORE_METADATA_FIELDS)[number];

export type MetadataContributor = { name: string; role: string };
export type MetadataIdentifier = { scheme: string; value: string };

/** Value shapes of the standard fields. */
export type CoreMetadataValues = {
  subtitle: string;
  authors: string[];
  /** "Herbert, Frank"; several authors joined by " & ". */
  authorSort: string;
  contributors: MetadataContributor[];
  series: string;
  seriesIndex: number;
  description: string;
  publisher: string;
  published: string;
  language: string;
  identifiers: MetadataIdentifier[];
  subjects: string[];
};

/** A `fields` payload: standard keys and provider extension keys (`<plugin id>.<name>`). */
export type MetadataFields = Partial<CoreMetadataValues> & Record<string, unknown>;

/** `user`, `file`, or `plugin:<id>`. */
export type MetadataSource = "user" | "file" | `plugin:${string}`;

export type MetadataCandidate = { source: MetadataSource; value: unknown; updatedAt: string };

export type MetadataField = {
  field: string;
  /** The resolved value; null when the user cleared the field. */
  value: unknown;
  source: MetadataSource;
  /** Every source's record, resolved order first. */
  candidates: MetadataCandidate[];
};

export type BookMetadataRecord = {
  bookId: Id;
  fields: MetadataField[];
  tags: string[];
  rating: number | null;
  /** The extractor generation of the file values; null = never extracted. */
  extractedVersion: number | null;
};

/** Library 1.40: many books' resolved values of the fields asked for, without their sources. */
export type BookMetadataListQuery = { bookIds: Id[]; fields: string[] };
export type BookMetadataValues = {
  bookId: Id;
  /** By field; one without a value, or cleared by the user, is absent. */
  fields: MetadataFields;
};

export const BOOK_METADATA_LIST_BOOKS = 500;
export const BOOK_METADATA_LIST_FIELDS = 16;

export function normalizeBookMetadataListQuery(input: BookMetadataListQuery): BookMetadataListQuery {
  const { bookIds, fields } = input ?? {};
  const texts = (value: unknown, limit: number): value is string[] =>
    Array.isArray(value) &&
    value.length <= limit &&
    new Set(value).size === value.length &&
    value.every((entry) => typeof entry === "string" && entry.length > 0 && entry.length <= 256);
  if (
    !texts(bookIds, BOOK_METADATA_LIST_BOOKS) ||
    !texts(fields, BOOK_METADATA_LIST_FIELDS) ||
    !fields.length ||
    !fields.every(isValidMetadataFieldKey)
  )
    throw new AppError(
      "library/invalid-input",
      `Expected at most ${BOOK_METADATA_LIST_BOOKS} distinct book ids and 1..${BOOK_METADATA_LIST_FIELDS} metadata fields`,
    );
  return { bookIds: [...bookIds], fields: [...fields] };
}

export type TagSummary = { name: string; bookCount: number };

export const TAG_MAX_CHARS = 64;
export const TAGS_PER_BOOK = 64;
/** Mirrors `CORE_VALUE_MAX_BYTES` in Rust: room for the longest value a writer produces. */
const CORE_VALUE_MAX_BYTES = 128 * 1024;
const EXTENSION_VALUE_MAX_BYTES = 4 * 1024;

const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** A standard key, or `<plugin id>.<name>` for a provider's extension field. */
export function isValidMetadataFieldKey(key: string): boolean {
  const dot = key.indexOf(".");
  if (dot < 0) return /^[a-z][A-Za-z0-9]{0,63}$/.test(key);
  return PLUGIN_ID.test(key.slice(0, dot)) && /^[A-Za-z0-9_-]{1,64}$/.test(key.slice(dot + 1));
}

/** The plugin a key belongs to; null for a standard key. */
export function metadataFieldNamespace(key: string): string | null {
  const dot = key.indexOf(".");
  return dot < 0 ? null : key.slice(0, dot);
}

export function isCoreMetadataField(key: string): key is CoreMetadataField {
  return (CORE_METADATA_FIELDS as readonly string[]).includes(key);
}

/** A tag's display spelling: trimmed, inner whitespace collapsed, Unicode-normalized. */
export function normalizeTagName(name: string): string {
  return name.normalize("NFC").trim().split(/\s+/u).join(" ");
}

/** A tag's identity; equal keys are one tag. Mirrors `tag_key` in Rust. */
export function tagKey(name: string): string {
  return normalizeTagName(name).toLowerCase();
}

/** Length in Unicode code points, the unit the native projector counts in. */
const codePoints = (value: string) => value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "_").length;

export function checkedTagName(name: string): string {
  const normalized = normalizeTagName(name);
  if (!normalized || codePoints(normalized) > TAG_MAX_CHARS)
    throw new AppError("library/invalid-tag", `A tag must be 1 to ${TAG_MAX_CHARS} characters`);
  return normalized;
}

/** Half stars from 0.5 to 5; null clears. */
export function checkedRating(rating: number | null): number | null {
  if (rating === null) return null;
  if (!Number.isFinite(rating) || rating < 0.5 || rating > 5 || !Number.isInteger(rating * 2))
    throw new AppError("library/invalid-metadata", "A rating is 0.5 to 5 stars in half stars");
  return rating;
}

const text = (value: unknown, key: string, max = 2000): string => {
  if (typeof value !== "string") throw new AppError("library/invalid-metadata", `${key} must be text`);
  const trimmed = value.trim();
  if (codePoints(trimmed) > max) throw new AppError("library/invalid-metadata", `${key} is too long`);
  return trimmed;
};

const list = (value: unknown, key: string): string[] => {
  if (!Array.isArray(value)) throw new AppError("library/invalid-metadata", `${key} must be a list`);
  const seen = new Set<string>();
  return value
    .map((item) => text(item, key, 500))
    .filter((item) => item && !seen.has(item.toLowerCase()) && seen.add(item.toLowerCase()));
};

/**
 * Check and normalize a value written to a standard field. Empty text and
 * empty lists become null (the user's explicit "empty").
 */
export function normalizeCoreMetadataValue(key: CoreMetadataField, value: unknown): unknown {
  if (value === null) return null;
  switch (key) {
    case "subtitle":
    case "authorSort":
    case "series":
    case "publisher":
    case "language":
      return text(value, key) || null;
    case "description":
      return text(value, key, 20000) || null;
    case "published": {
      const date = text(value, key);
      if (!date) return null;
      if (!/^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/.test(date))
        throw new AppError("library/invalid-metadata", "published is YYYY, YYYY-MM or YYYY-MM-DD");
      return date;
    }
    case "seriesIndex": {
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
        throw new AppError("library/invalid-metadata", "seriesIndex must be a non-negative number");
      return value;
    }
    case "authors":
    case "subjects": {
      const items = list(value, key);
      return items.length ? items : null;
    }
    case "contributors": {
      if (!Array.isArray(value)) throw new AppError("library/invalid-metadata", "contributors must be a list");
      const items = value
        .map((item) => {
          const record = item as Partial<MetadataContributor>;
          return {
            name: text(record?.name, "contributor name", 500),
            role: text(record?.role, "contributor role", 16),
          };
        })
        .filter((item) => item.name && item.role);
      return items.length ? items : null;
    }
    case "identifiers": {
      if (!Array.isArray(value)) throw new AppError("library/invalid-metadata", "identifiers must be a list");
      const items = value
        .map((item) => {
          const record = item as Partial<MetadataIdentifier>;
          const scheme = text(record?.scheme, "identifier scheme", 32).toLowerCase();
          const raw = text(record?.value, "identifier value", 200);
          return { scheme, value: scheme === "isbn" ? normalizeIsbn(raw) : raw };
        })
        .filter((item): item is MetadataIdentifier => Boolean(item.scheme && item.value));
      return items.length ? items : null;
    }
  }
}

/** An ISBN-10 or ISBN-13 without separators; throws when the digits are not one. Mirrors Rust `normalize_isbn`. */
export function normalizeIsbn(value: string): string {
  const bare = value
    .trim()
    .replace(/^(urn:isbn:|isbn:?)/i, "")
    .replace(/[\s‐‑-]/g, "")
    .toUpperCase();
  if (/^\d{13}$/.test(bare) || /^\d{9}[\dX]$/.test(bare)) return bare;
  throw new AppError("library/invalid-metadata", `Not an ISBN: ${value}`);
}

/** Check an extension field value: JSON, bounded. */
export function checkedExtensionValue(key: string, value: unknown): unknown {
  const json = JSON.stringify(value);
  if (json === undefined) throw new AppError("library/invalid-metadata", `${key} is not JSON`);
  if (new TextEncoder().encode(json).length > EXTENSION_VALUE_MAX_BYTES)
    throw new AppError("library/invalid-metadata", `${key} is too large`);
  return JSON.parse(json) as unknown;
}

/** Check a whole `fields` payload a writer is about to commit. */
export function checkedMetadataFields(
  fields: Record<string, unknown>,
  options: { allowNull: boolean; namespace?: string },
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(fields)) {
    if (!isValidMetadataFieldKey(key)) throw new AppError("library/invalid-metadata", `Unknown field ${key}`);
    const namespace = metadataFieldNamespace(key);
    if (namespace !== null && options.namespace !== undefined && namespace !== options.namespace)
      throw new AppError("library/invalid-metadata", `${options.namespace} cannot write ${key}`);
    const value =
      namespace === null && isCoreMetadataField(key)
        ? normalizeCoreMetadataValue(key, raw)
        : raw === null
          ? null
          : checkedExtensionValue(key, raw);
    if (value === null && !options.allowNull) continue;
    if (namespace === null && new TextEncoder().encode(JSON.stringify(value)).length > CORE_VALUE_MAX_BYTES)
      throw new AppError("library/invalid-metadata", `${key} is too large`);
    out[key] = value;
  }
  return out;
}

/** The resolved value of one field, or undefined when no source has it. */
export function resolvedMetadataValue<K extends CoreMetadataField>(
  record: Pick<BookMetadataRecord, "fields"> | null | undefined,
  key: K,
): CoreMetadataValues[K] | null | undefined;
export function resolvedMetadataValue(
  record: Pick<BookMetadataRecord, "fields"> | null | undefined,
  key: string,
): unknown;
export function resolvedMetadataValue(
  record: Pick<BookMetadataRecord, "fields"> | null | undefined,
  key: string,
): unknown {
  return record?.fields.find((field) => field.field === key)?.value;
}

/**
 * What a book files under when the shelf (or the agent) orders by author: its
 * effective sort name when it has one, else its author line. `authorSort` on
 * the shelf row is already the effective one (docs/features/book-metadata.md).
 */
export function authorOrderKey(book: { author?: string | null; authorSort?: string | null }): string {
  return book.authorSort || book.author || "";
}
