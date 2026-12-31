import type { TFunction } from "i18next";
import { authorOrderKey } from "@read-aware/core";
import type { PluginShelfGroups } from "@/features/plugins/runtime";
import type { Collection, LibraryBook, ShelfEntry, ShelfSection } from "@/features/library/lib/library-types";
import { fileFormatName } from "./file-format-name";
import { isShelfFacetGroup, type ShelfGroup, type ShelfSort, type ShelfView } from "./shelf-view";

/** A collection with its member books, as the shelf orders it among the books. */
export type ShelfCollection = { collection: Collection; members: LibraryBook[] };

type Entry = ShelfEntry;

function recentTime(book: LibraryBook): number {
  return new Date(book.lastOpenedAt ?? book.updatedAt).getTime();
}

// A collection takes its place from itself and what is inside it: it was
// read when it was last opened or its most recently read member was,
// whichever is later, and is as far along as its furthest member. It has no
// author, so it files under its own name; it was added when it was made. A
// collection never opened and holding nothing read falls back to when it was
// made, with no progress.
function entryRecent(entry: Entry): number {
  if (entry.kind === "book") return recentTime(entry.book);
  const { collection, members } = entry;
  const times = members.map(recentTime);
  if (collection.lastOpenedAt) times.push(new Date(collection.lastOpenedAt).getTime());
  return times.length > 0 ? Math.max(...times) : new Date(collection.createdAt).getTime();
}
const entryAdded = (entry: Entry) =>
  new Date(entry.kind === "book" ? entry.book.createdAt : entry.collection.createdAt).getTime();
const entryTitle = (entry: Entry) => (entry.kind === "book" ? entry.book.title : entry.collection.name);
// A book files under its sort name when it has one ("Herbert, Frank"), else its author line.
const entryAuthor = (entry: Entry) => (entry.kind === "book" ? authorOrderKey(entry.book) : entry.collection.name);
const entryProgress = (entry: Entry) =>
  entry.kind === "book"
    ? entry.book.progressPercent
    : Math.max(0, ...entry.members.map((book) => book.progressPercent));
const entryStarred = (entry: Entry) => entry.kind === "book" && Boolean(entry.book.starred);

/** What an entry sorts by, worked out once: comparisons outnumber entries by far. */
type SortKeys = { starred: number; amount: number; text: string; tie: string };

function sortKeys(entry: Entry, sort: ShelfSort): SortKeys {
  const starred = Number(entryStarred(entry));
  switch (sort) {
    case "added":
      return { starred, amount: entryAdded(entry), text: "", tie: "" };
    case "title":
      return { starred, amount: 0, text: entryTitle(entry), tie: "" };
    case "author":
      return { starred, amount: 0, text: entryAuthor(entry), tie: entryTitle(entry) };
    case "progress":
      return { starred, amount: entryProgress(entry), text: "", tie: "" };
    case "recent":
    default:
      return { starred, amount: entryRecent(entry), text: "", tie: "" };
  }
}

const collator = new Intl.Collator();
const compareText = (a: string, b: string) => (a === b ? 0 : collator.compare(a, b));

/** The entries in the chosen order, starred books ahead of the rest. */
function sortEntries(entries: Entry[], sort: ShelfSort): Entry[] {
  return entries
    .map((entry) => ({ entry, keys: sortKeys(entry, sort) }))
    .sort(
      ({ keys: a }, { keys: b }) =>
        b.starred - a.starred || b.amount - a.amount || compareText(a.text, b.text) || compareText(a.tie, b.tie),
    )
    .map(({ entry }) => entry);
}

const STATUS_ORDER: LibraryBook["readingStatus"][] = ["reading", "unread", "finished"];

function statusLabel(status: LibraryBook["readingStatus"], t: TFunction<"shelf">): string {
  switch (status) {
    case "reading":
      return t("groupSection.reading");
    case "unread":
      return t("groupSection.unread");
    case "finished":
      return t("groupSection.finished");
  }
}

function groupLabel(book: LibraryBook, group: ShelfGroup, t: TFunction<"shelf">): string {
  if (group === "author") return book.author || t("groupSection.unknownAuthor");
  if (group === "format") return fileFormatName(book.format) ?? t("groupSection.noFile");
  return "";
}

/**
 * Turn the books and collections into the sections to render for the current
 * view. `group: "none"` yields a single unlabeled section (a flat shelf) where
 * collections stand among the books in the chosen order. A grouping sorts
 * books by status, author or format; a collection has none of these, so the
 * collections lead in a section of their own. Entries are sorted before
 * grouping, so order is preserved within each section.
 *
 * A plugin's grouping (`facet`) says which groups there are and which of them
 * each book is in: a book in several stands in each, one in none stands last.
 * Until the plugin has answered the shelf is flat.
 */
export function deriveShelfView(
  books: LibraryBook[],
  collections: ShelfCollection[],
  view: ShelfView,
  t: TFunction<"shelf">,
  facet: PluginShelfGroups | null = null,
): ShelfSection[] {
  const asEntry = (book: LibraryBook): Entry => ({ kind: "book", book });
  const sortBooks = (list: LibraryBook[]) =>
    sortEntries(list.map(asEntry), view.sort).flatMap((entry) => (entry.kind === "book" ? [entry.book] : []));
  // Members follow the shelf's order too, so the stack's front cover is the
  // member this view would show first.
  const collectionEntries: Entry[] = collections.map(({ collection, members }) => ({
    kind: "collection",
    collection,
    members: sortBooks(members),
  }));

  const byPlugin = isShelfFacetGroup(view.group);
  if (view.group === "none" || (byPlugin && !facet)) {
    const entries = sortEntries([...collectionEntries, ...books.map(asEntry)], view.sort);
    return entries.length ? [{ id: "", label: "", entries }] : [];
  }

  const sorted = sortBooks(books);
  const lead: ShelfSection[] = collectionEntries.length
    ? [{ id: "collections", label: t("groupSection.collections"), entries: sortEntries(collectionEntries, view.sort) }]
    : [];

  if (view.group === "status") {
    return [
      ...lead,
      ...STATUS_ORDER.map((key) => ({
        id: key,
        label: statusLabel(key, t),
        entries: sorted.filter((book) => book.readingStatus === key).map(asEntry),
      })).filter((section) => section.entries.length > 0),
    ];
  }

  if (byPlugin && facet) {
    const held = new Map(facet.groups.map(({ id }) => [id, [] as Entry[]]));
    const others: Entry[] = [];
    for (const book of sorted) {
      const ids = facet.books[book.id];
      if (!ids?.length) others.push(asEntry(book));
      else for (const id of ids) held.get(id)?.push(asEntry(book));
    }
    return [
      ...lead,
      // Set apart from the shelf's own ids: a plugin may call a group "collections".
      ...facet.groups.map(({ id, label }) => ({ id: `group:${id}`, label, entries: held.get(id)! })),
      { id: "others", label: t("groupSection.others"), entries: others },
    ].filter((section) => section.entries.length > 0);
  }

  // author / format: bucket in sorted order, then order the groups alphabetically.
  const groups = new Map<string, Entry[]>();
  for (const book of sorted) {
    const label = groupLabel(book, view.group, t);
    const bucket = groups.get(label);
    if (bucket) bucket.push(asEntry(book));
    else groups.set(label, [asEntry(book)]);
  }

  return [
    ...lead,
    ...[...groups.entries()]
      .sort(([a], [b]) => compareText(a, b))
      .map(([label, entries]) => ({ id: `group:${label}`, label, entries })),
  ];
}
