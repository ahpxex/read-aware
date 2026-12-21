/**
 * The reading engine's metadata as the book's `file` descriptive fields —
 * for the formats only the engine reads (PDF, RAR/7z/tar comics, RTF,
 * Markdown) and for native extraction that failed. The native extractors in
 * crates/store produce the same shapes for the formats they read.
 */
import { normalizeIsbn, type MetadataFields } from "@read-aware/core";
import type { BookMetadata as EngineMetadata, LanguageMap as FoliateLanguageMap } from "@foliate/book";
type Contributor =
  | string
  | { name?: string | FoliateLanguageMap; sortAs?: string | FoliateLanguageMap; role?: string | string[] };
type Identifier = string | { scheme: string; value: string };

/** The engine's contributor roles → MARC relators; authors are their own field. */
const ROLE_RELATORS: Record<string, string> = {
  translator: "trl",
  editor: "edt",
  illustrator: "ill",
  artist: "art",
  colorist: "clr",
  narrator: "nrt",
};

const localized = (value: string | FoliateLanguageMap | undefined | null): string => {
  if (!value) return "";
  if (typeof value === "string") return value;
  return value[Object.keys(value)[0] ?? ""] ?? "";
};

const clean = (value: string | undefined | null) => value?.replace(/\s+/g, " ").trim() ?? "";

/**
 * What one value may hold. File metadata is untrusted and the writer rejects
 * oversized values, which would lose the whole extraction; mirrors the native
 * extractors (crates/store/src/metadata.rs).
 */
const TEXT_MAX_CHARS = 2000;
const DESCRIPTION_MAX_CHARS = 20_000;
const LIST_MAX_ITEMS = 64;
const LIST_ITEM_MAX_CHARS = 500;
/** What the store's projector admits for one value (`CORE_VALUE_MAX_BYTES`). */
const VALUE_MAX_BYTES = 128 * 1024;
const clip = (value: string, max: number) => Array.from(value).slice(0, max).join("");
const utf8 = new TextEncoder();
/**
 * A list's leading items, as many as keep the list's JSON within what the
 * projector admits for one value. The caps above bound characters, but a
 * control character takes six bytes once escaped: sixty-four items of five
 * hundred would no longer fit. Mirrors `within_value_limit` in
 * crates/store/src/metadata.rs.
 */
function withinValueLimit<T>(items: T[]): T[] {
  let size = "[]".length;
  const kept: T[] = [];
  for (const item of items) {
    const next = size + utf8.encode(JSON.stringify(item)).length + (kept.length ? 1 : 0);
    if (next > VALUE_MAX_BYTES) break;
    size = next;
    kept.push(item);
  }
  return kept;
}
const clipItems = (values: string[]) =>
  withinValueLimit(values.slice(0, LIST_MAX_ITEMS).map((value) => clip(value, LIST_ITEM_MAX_CHARS)));

const names = (value: unknown): string[] =>
  (Array.isArray(value) ? value : value == null ? [] : [value])
    .map((item: Contributor) => clean(typeof item === "string" ? item : localized(item?.name)))
    .filter(Boolean);

/**
 * The authors' sort names joined by " & ", once per author (the first
 * spelling of a repeated name), when every author has one; one name when
 * every author carries the same one (calibre puts the whole list's sort name
 * on each). Mirrors
 * `DescriptiveFields::author_sort` in crates/store/src/metadata.rs.
 */
function authorSort(value: unknown): string {
  const seen = new Set<string>();
  const sorts: string[] = [];
  for (const item of (Array.isArray(value) ? value : value == null ? [] : [value]) as Contributor[]) {
    const name = clean(typeof item === "string" ? item : localized(item?.name));
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const sort = typeof item === "string" ? "" : clean(localized(item?.sortAs));
    if (!sort) return "";
    sorts.push(sort);
  }
  // calibre writes the whole list's sort name on every author: the same value
  // on each is that one name, not one per author.
  if (sorts.every((sort) => sort === sorts[0])) return sorts[0] ?? "";
  return sorts.join(" & ");
}

/** Plain text from an HTML description, paragraphs kept apart. */
export function plainDescription(value: string): string {
  if (!value.includes("<")) return value.trim();
  const doc = new DOMParser().parseFromString(value, "text/html");
  for (const block of Array.from(doc.querySelectorAll("p, br, div, li, h1, h2, h3, h4, h5, h6, tr")))
    block.append("\n");
  return (doc.body.textContent ?? "")
    .split("\n")
    .map((line) => clean(line))
    .filter(Boolean)
    .join("\n\n");
}

/** `YYYY`, `YYYY-MM` or `YYYY-MM-DD` from an ISO or PDF date; null when it names no year. Mirrors Rust `published_date`. */
export function publishedDate(value: string): string | null {
  const match = /^(?:D:)?(\d{4})(?:-?(\d{2})(?:-?(\d{2}))?)?/.exec(value.trim());
  if (!match || match[1] === "0000" || match[1] === "0101") return null;
  const [, year, month, day] = match;
  const monthOk = month !== undefined && Number(month) >= 1 && Number(month) <= 12;
  const dayOk = day !== undefined && Number(day) >= 1 && Number(day) <= 31;
  if (monthOk && dayOk) return `${year}-${month}-${day}`;
  if (monthOk) return `${year}-${month}`;
  return year!;
}

function identifiers(metadata: EngineMetadata): Array<{ scheme: string; value: string }> {
  const raw: Identifier[] = [
    ...(metadata.identifier ? [metadata.identifier] : []),
    ...(Array.isArray(metadata.altIdentifier)
      ? metadata.altIdentifier
      : metadata.altIdentifier
        ? [metadata.altIdentifier]
        : []),
  ];
  const out: Array<{ scheme: string; value: string }> = [];
  for (const item of raw) {
    const [scheme, value] = typeof item === "string" ? ["", item] : [item.scheme, item.value];
    let entry: { scheme: string; value: string } | null = null;
    if (/isbn/i.test(scheme) || /^urn:isbn:/i.test(value)) {
      try {
        entry = { scheme: "isbn", value: normalizeIsbn(value) };
      } catch {
        // Not an ISBN after all: a malformed identifier is not recorded.
        entry = null;
      }
    } else if (/^urn:uuid:/i.test(value)) entry = { scheme: "uuid", value: value.slice(9) };
    else if (/^(mobi-asin|amazon)$/i.test(scheme) && value.trim()) entry = { scheme: "asin", value: value.trim() };
    else if (scheme && value.trim()) entry = { scheme: scheme.toLowerCase(), value: value.trim() };
    if (entry && !out.some((known) => known.scheme === entry.scheme && known.value === entry.value)) out.push(entry);
  }
  return out;
}

function series(metadata: EngineMetadata): { name: string; index: number | null } | null {
  const value = metadata.belongsTo?.series;
  const first = Array.isArray(value) ? value[0] : value;
  const name = clean(localized(first?.name));
  if (!name) return null;
  const index = first?.position == null ? NaN : Number(first.position);
  return { name, index: Number.isFinite(index) && index >= 0 ? index : null };
}

const unique = (values: string[]) => {
  const seen = new Set<string>();
  return values.filter((value) => !seen.has(value.toLowerCase()) && Boolean(seen.add(value.toLowerCase())));
};

export function fieldsFromEngineMetadata(metadata: EngineMetadata | undefined): MetadataFields {
  if (!metadata) return {};
  const fields: MetadataFields = {};
  const subtitle = clip(clean(metadata.subtitle), TEXT_MAX_CHARS);
  if (subtitle) fields.subtitle = subtitle;
  const authors = clipItems(unique(names(metadata.author)));
  if (authors.length) fields.authors = authors;
  const sort = clip(authorSort(metadata.author), TEXT_MAX_CHARS);
  if (sort) fields.authorSort = sort;
  const contributors = withinValueLimit(
    Object.entries(ROLE_RELATORS)
      .flatMap(([role, relator]) =>
        names((metadata as Record<string, unknown>)[role]).map((name) => ({
          name: clip(name, LIST_ITEM_MAX_CHARS),
          role: relator,
        })),
      )
      .slice(0, LIST_MAX_ITEMS),
  );
  if (contributors.length) fields.contributors = contributors;
  const found = series(metadata);
  if (found) {
    fields.series = clip(found.name, TEXT_MAX_CHARS);
    if (found.index !== null) fields.seriesIndex = found.index;
  }
  const description = metadata.description ? clip(plainDescription(metadata.description), DESCRIPTION_MAX_CHARS) : "";
  if (description) fields.description = description;
  const publisher = names(metadata.publisher)[0];
  if (publisher) fields.publisher = clip(publisher, TEXT_MAX_CHARS);
  const published = metadata.published ? publishedDate(metadata.published) : null;
  if (published) fields.published = published;
  const language = clean(Array.isArray(metadata.language) ? metadata.language[0] : metadata.language);
  if (language && language !== "und") fields.language = clip(language, TEXT_MAX_CHARS);
  const ids = withinValueLimit(
    identifiers(metadata)
      .slice(0, LIST_MAX_ITEMS)
      .map((id) => ({ scheme: clip(id.scheme, 32), value: clip(id.value, 200) })),
  );
  if (ids.length) fields.identifiers = ids;
  const subjects = clipItems(unique(names(metadata.subject)));
  if (subjects.length) fields.subjects = subjects;
  return fields;
}
