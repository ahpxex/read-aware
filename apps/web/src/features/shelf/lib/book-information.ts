import {
  resolvedMetadataValue,
  type BookMetadataRecord,
  type MetadataContributor,
  type MetadataField,
  type MetadataIdentifier,
} from "@read-aware/core";

/** How an extension field a provider declared is shown. */
export type ExtensionFieldDeclaration = {
  label: string;
  type: "text" | "number" | "rating" | "url" | "date" | "list";
  /** A rating's scale (Douban rates out of 10); stars show it out of 5. Default 5. */
  max?: number;
};

/** One labelled line of a book's descriptive information, before it is labelled. */
export type BookInformationEntry =
  | { kind: "authors"; names: string[]; field: MetadataField | undefined }
  | { kind: "contributor"; role: string; name: string; field: MetadataField | undefined }
  | {
      kind: "standard";
      key: "subtitle" | "authorSort" | "publisher" | "published" | "language";
      value: string;
      field: MetadataField | undefined;
    }
  | { kind: "identifier"; scheme: string; value: string; field: MetadataField | undefined }
  | { kind: "extension"; value: unknown; declaration: ExtensionFieldDeclaration; field: MetadataField };

/** What the book details' information page shows; an empty one has nothing to show. */
export type BookInformation = {
  entries: BookInformationEntry[];
  subjects: { values: string[]; field: MetadataField | undefined } | null;
  description: { text: string; field: MetadataField | undefined } | null;
};

/** Identifier schemes a reader can look up; files' own bookkeeping ids (uuid,
 * calibre, fb2 document ids) identify nothing for a reader. */
const PUBLIC_IDENTIFIERS = new Set(["isbn", "issn", "asin", "doi", "google", "goodreads", "douban", "oclc", "lccn"]);

/**
 * The descriptive information a book's record resolves to, in display order.
 * The single derivation behind both the details page's entry row (whether it
 * has anything to summarize) and the information page itself, so the two
 * never disagree. The series is not here: it shows under the title, with the
 * book's identity, and the single author is the book's own author line.
 */
export function bookInformation(
  record: BookMetadataRecord,
  extensions: Readonly<Record<string, ExtensionFieldDeclaration>>,
  /** The shelf row's effective sort name: a file's sort name for other names is not shown. */
  authorSort: string | null = null,
): BookInformation {
  const field = (key: string) => record.fields.find((entry) => entry.field === key);
  const entries: BookInformationEntry[] = [];

  const authors = resolvedMetadataValue(record, "authors");
  if (Array.isArray(authors) && authors.length > 1)
    entries.push({ kind: "authors", names: authors, field: field("authors") });
  if (authorSort) entries.push({ kind: "standard", key: "authorSort", value: authorSort, field: field("authorSort") });
  const contributors = resolvedMetadataValue(record, "contributors") as MetadataContributor[] | null | undefined;
  for (const contributor of contributors ?? [])
    entries.push({ kind: "contributor", role: contributor.role, name: contributor.name, field: field("contributors") });
  for (const key of ["subtitle", "publisher", "published", "language"] as const) {
    const value = resolvedMetadataValue(record, key);
    if (typeof value === "string" && value) entries.push({ kind: "standard", key, value, field: field(key) });
  }
  const identifiers = resolvedMetadataValue(record, "identifiers") as MetadataIdentifier[] | null | undefined;
  for (const identifier of identifiers ?? []) {
    if (!PUBLIC_IDENTIFIERS.has(identifier.scheme)) continue;
    entries.push({
      kind: "identifier",
      scheme: identifier.scheme,
      value: identifier.value,
      field: field("identifiers"),
    });
  }
  for (const entry of record.fields) {
    // Undeclared extension fields (an uninstalled provider's) are kept in the data, not shown.
    const declaration = extensions[entry.field];
    if (!declaration || entry.value === null || entry.value === undefined) continue;
    entries.push({ kind: "extension", value: entry.value, declaration, field: entry });
  }

  const subjects = resolvedMetadataValue(record, "subjects");
  const description = resolvedMetadataValue(record, "description");
  return {
    entries,
    subjects: Array.isArray(subjects) && subjects.length ? { values: subjects, field: field("subjects") } : null,
    description:
      typeof description === "string" && description ? { text: description, field: field("description") } : null,
  };
}

export function hasBookInformation(information: BookInformation): boolean {
  return information.entries.length > 0 || information.subjects !== null || information.description !== null;
}

const PROVIDER_SOURCE = "plugin:";

/** The entries apart by who gave them: the file and the reader first, then each metadata provider, in display order. */
export function informationBySource(entries: readonly BookInformationEntry[]): {
  own: BookInformationEntry[];
  provided: Array<{ pluginId: string; entries: BookInformationEntry[] }>;
} {
  const own: BookInformationEntry[] = [];
  const provided = new Map<string, BookInformationEntry[]>();
  for (const entry of entries) {
    const source = entry.field?.source;
    if (!source?.startsWith(PROVIDER_SOURCE)) {
      own.push(entry);
      continue;
    }
    const pluginId = source.slice(PROVIDER_SOURCE.length);
    provided.set(pluginId, [...(provided.get(pluginId) ?? []), entry]);
  }
  return { own, provided: [...provided].map(([pluginId, given]) => ({ pluginId, entries: given })) };
}

/** A language tag's name in the interface language, or the tag when the platform does not know it. */
export function languageName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code;
  } catch {
    // Not a language tag the platform knows: the tag itself is the best label.
    return code;
  }
}

/**
 * The one-line glimpse the entry row gives of the information page: who
 * published the book, when, and in what language. Null when the record names
 * none of them; the row then carries its title alone.
 */
export function bookInformationSummary(information: BookInformation, locale: string): string | null {
  const parts: string[] = [];
  for (const key of ["publisher", "published", "language"] as const) {
    const entry = information.entries.find((candidate) => candidate.kind === "standard" && candidate.key === key);
    if (entry?.kind !== "standard") continue;
    parts.push(key === "language" ? languageName(entry.value, locale) : entry.value);
  }
  return parts.length ? parts.join(" · ") : null;
}
