import { useEffect, useMemo, useState } from "react";
import { useAtom, useAtomValue } from "jotai";
import { useTranslation } from "@/i18n";
import { filterBooks, filterFacets, isFiltered, useShelfFacets } from "@/features/shelf";
import { deriveShelfView, type ShelfCollection } from "@/features/shelf";
import { isPluginShelfKey } from "@/features/shelf";
import { usePage } from "@/state/page";
import { shelfScope, type ShelfFilter } from "@/features/shelf";
import type { LibraryBook } from "../lib/library-types";
import { useShelfLayoutBlock } from "./useShelfLayoutBlock";
import type { ShelfSource } from "../state/shelf-source";

const NONE: LibraryBook[] = [];
const ALL: ShelfFilter = {};

/** Prepared imports to show in their sorted places: at once on an empty shelf, otherwise only once an import is slow. */
function useVisiblePendingBooks(books: LibraryBook[], pendingBooks: LibraryBook[]): LibraryBook[] {
  const [show, setShow] = useState(false);
  // Native imports normally finish before feedback is useful. Slow imports use
  // their fully prepared book record as a sorted placeholder, so the reserved
  // slot and the committed book's final slot are identical.
  useEffect(() => {
    if (pendingBooks.length === 0) {
      setShow(false);
      return;
    }
    if (books.length === 0) {
      setShow(true);
      return;
    }
    const timer = window.setTimeout(() => setShow(true), 450);
    return () => window.clearTimeout(timer);
  }, [books.length, pendingBooks.length]);
  return books.length === 0 || show ? pendingBooks : NONE;
}

/** What this page is looking at, and the books and collections that leaves, in order and in sections. */
export function useShelfContents({ books, pendingBooks = NONE, collections }: ShelfSource) {
  const { t } = useTranslation(["shelf", "common"]);
  const scope = shelfScope(usePage());
  const view = useAtomValue(scope.view);
  const [activeCollectionId, setActiveCollectionId] = useAtom(scope.collection);
  const [narrowing, setNarrowing] = useAtom(scope.narrowing);
  const [filter, setFilter] = useAtom(scope.filter);

  const visiblePendingBooks = useVisiblePendingBooks(books, pendingBooks);
  const pendingBookIds = useMemo(() => new Set(visiblePendingBooks.map((book) => book.id)), [visiblePendingBooks]);
  const shelfBooks = useMemo(() => [...books, ...visiblePendingBooks], [books, visiblePendingBooks]);

  const activeCollection = activeCollectionId ? (collections.find((c) => c.id === activeCollectionId) ?? null) : null;
  // Pop back to the top level if the open collection was deleted.
  useEffect(() => {
    if (activeCollectionId && !collections.some((c) => c.id === activeCollectionId)) setActiveCollectionId(null);
  }, [activeCollectionId, collections, setActiveCollectionId]);

  const facetKeys = useMemo(
    () => [...new Set([...(isPluginShelfKey(view.group) ? [view.group] : []), ...filterFacets(filter)])],
    [view.group, filter],
  );
  const facets = useShelfFacets(facetKeys, books);
  // A filter by a plugin's groups applies once the plugin has said what is in them: until then, what was shown stays.
  const [applied, setApplied] = useState(filter);
  if (!facets.pending && applied !== filter) setApplied(filter);
  const filtered = isFiltered(applied);

  const layout = useShelfLayoutBlock(view.layout);
  /** Every book of this place, those inside collections too, where no tile stands for them. */
  const flat = filtered || layout.shown || layout.waiting;
  const visible = useMemo(() => {
    const here = activeCollection
      ? shelfBooks.filter((b) => b.collectionId === activeCollection.id)
      : flat
        ? shelfBooks
        : shelfBooks.filter((b) => !b.collectionId);
    return filterBooks(here, applied, facets.groups);
  }, [activeCollection, flat, shelfBooks, applied, facets.groups]);

  // Collections stand among the books at the top level only, with their true members.
  const shelfCollections: ShelfCollection[] = useMemo(() => {
    if (activeCollectionId || flat) return [];
    const members = new Map<string, LibraryBook[]>();
    for (const book of books) {
      if (!book.collectionId) continue;
      const list = members.get(book.collectionId) ?? [];
      list.push(book);
      members.set(book.collectionId, list);
    }
    return collections.map((collection) => ({ collection, members: members.get(collection.id) ?? [] }));
  }, [activeCollectionId, flat, books, collections]);

  const facet = facets.groups.get(view.group) ?? null;
  const allSections = useMemo(
    () => deriveShelfView(visible, shelfCollections, view, t, facet),
    [visible, shelfCollections, view, t, facet],
  );
  // One of the grouping's groups shown alone. It belongs to where it was
  // chosen: another grouping, another collection, or a group that no longer
  // holds a book shows them all.
  const groupingLevel = `${activeCollectionId ?? ""} ${view.group}`;
  const alone =
    narrowing?.level === groupingLevel ? allSections.find((section) => section.id === narrowing.section) : undefined;
  const sections = useMemo(() => (alone ? [alone] : allSections), [alone, allSections]);
  const selectable = useMemo(
    () => (alone ? alone.entries.flatMap((entry) => (entry.kind === "book" ? [entry.book] : [])) : visible),
    [alone, visible],
  );

  // For a plugin in place of the covers: each book once, in the order of the sections.
  const inOrder = useMemo(
    () =>
      layout.block
        ? [
            ...new Set(
              sections.flatMap(({ entries }) =>
                entries.flatMap((entry) =>
                  entry.kind === "book" && !pendingBookIds.has(entry.book.id) ? [entry.book.id] : [],
                ),
              ),
            ),
          ]
        : [],
    [layout.block, sections, pendingBookIds],
  );
  // The library is read again with every page turned: the same books are not news.
  const [bookIds, setBookIds] = useState(inOrder);
  // And while the covers stand in for a layout that had nothing to show, it is not asked again.
  if (
    layout.shown &&
    bookIds !== inOrder &&
    (bookIds.length !== inOrder.length || bookIds.some((id, at) => id !== inOrder[at]))
  )
    setBookIds(inOrder);

  return {
    view,
    layout,
    bookIds,
    shelfBooks,
    pendingBookIds,
    activeCollectionId,
    setActiveCollectionId,
    activeCollection,
    filter,
    setFilter,
    filtered,
    clearFilter: () => setFilter(ALL),
    visible,
    sections,
    /** The books among them, which can be selected. */
    selectable,
    alone,
    narrow: (section: string | null) => setNarrowing(section === null ? null : { level: groupingLevel, section }),
    /** From the whole shelf inwards (`useShelfLevel`): a collection, a filter, a group. */
    level: [
      ...(activeCollectionId ? [`collection ${activeCollectionId}`] : []),
      ...(filtered ? [`filter ${JSON.stringify(applied)}`] : []),
      ...(alone ? [`group ${alone.id}`] : []),
    ],
    /** The same, where one filter and the next are one place: the books change, the page does not. */
    place: [activeCollectionId, filtered, alone?.id].map((step) => step ?? "").join("\n"),
  };
}
