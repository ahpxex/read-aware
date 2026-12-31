import { actorOrigin, type DomainActor } from "../platform/domain-actor";
import type { DomainActorOwners } from "./actor-owners";
/**
 * Library domain - books, source content, metadata, and collections.
 *
 * The public shape is deliberately uniform with every other domain:
 * `queries` inspect projections, `commands` commit state changes, and
 * `events.subscribe` observes committed domain events.
 */
import {
  AppError,
  type BookSummary,
  type ChapterRef,
  type CollectionSummary,
  type BookNavigationToc,
  type BookLocationSearch,
  type BookLocationSearchPage,
  type BookTextSnapshot,
  type BookTextPrepareOptions,
  type BookTextTaskSnapshot,
  type BookTextSearch,
  type ShelfTextSearch,
  type ShelfTextSearchResult,
  type BookTextHit,
  type BookRemovalReceipt,
  type BookRemovalCleanupQuery,
  type BookRemovalCleanupPage,
  type BookFileReleaseReceipt,
  type ReadingTarget,
} from "@read-aware/core";
import { i18n } from "../i18n";
import {
  addVirtualLibraryBook,
  createCollection,
  deleteCollection,
  listCollections,
  getBookRecord,
  getBookRecords,
  listLibraryBooks,
  removeLibraryBook,
  removeLibraryBooks,
  retryLibraryBookFileRelease,
  listLibraryRemovalCleanup,
  renameCollection,
  markCollectionOpened,
  setBooksCollection,
  setLibraryBookStarred,
  updateBookMetadata,
  updateVirtualLibraryBookTitle,
} from "../features/library/lib/library-db";
import { importBook } from "../features/library/lib/book-import";
import { getBookEnrichment, retryBookEnrichment, createEnrichmentObserver } from "./book-enrichment";
import { getBookContentState, createContentStateObserver } from "./book-content-state";
import { listDuplicateBooks, previewBookMerge, mergeDuplicateBooks, resolveMergedBook } from "./book-merge";
import { listBookFormats } from "./book-inspection";
import { searchBookText, searchShelfText, type BookTextSearchSource } from "../features/library/lib/book-text-search";
import { getBookNavigationToc, searchBookLocations } from "../features/library/lib/book-content-navigation";
import { listBookNavigationTargets } from "../features/library/lib/book-navigation-targets";
import { readBookRange } from "../features/library/lib/book-range";
import { listBookReferences, readBookReference } from "../features/library/lib/book-references";
import { listBookImages } from "../features/library/lib/book-images";
import type { LibraryBook } from "../features/library/lib/library-types";
import { observeLibraryInvalidation } from "./projection-invalidation";
import {
  getBookTextChapters,
  readBookTextChapter,
  searchBookTextChapters,
  searchShelfTexts,
  locateBookText,
  getBookTextSnapshot,
  createBookTextTaskOwner,
  type ChapterMeta,
  rangesOfBookText,
} from "../features/library/lib/book-text-store";
import { announceBooksChanged, announceCollectionsChanged, announceLibraryChanged } from "./library-announcements";
import { LIBRARY_EVENTS, domainSubscribe, type DomainEventSubscribe } from "./events";
import { chooseBookCover, resetBookCover, type PickedImage } from "./library-covers";
import {
  changeBookTags,
  editBooks,
  editBookMetadataFields,
  getBookMetadata,
  listBookMetadata,
  listTags,
  rateBook,
  removeTag,
  renameTag,
} from "./library-metadata";

export function toBookSummary(book: LibraryBook): BookSummary {
  return {
    id: book.id,
    title: book.title,
    author: book.author || undefined,
    format: book.format,
    starred: book.starred === true,
    collectionId: book.collectionId ?? null,
    addedAt: book.createdAt,
    updatedAt: book.updatedAt,
    lastOpenedAt: book.lastOpenedAt ?? undefined,
    fileName: book.fileName || undefined,
    fileSize: book.fileSize || undefined,
    ...(book.format === "virtual" ? {} : { fileOnDevice: book.fileLocal }),
    annotationCount: book.annotationCount,
    sourcePath: book.sourcePath ?? undefined,
    narrativity: book.narrativity ?? undefined,
    spoilerSensitive: book.spoilerSensitive ?? undefined,
    rating: book.rating ?? undefined,
    tags: book.tags?.length ? [...book.tags] : undefined,
    series: book.series ?? undefined,
    seriesIndex: book.seriesIndex ?? undefined,
    authorSort: book.authorSort ?? undefined,
  };
}

/**
 * The extracted chapters of a book's current source, extracting them first
 * when needed: their metadata only. Text and layout are read per chapter with
 * `readTextChapter`, so a book of any size is never held whole.
 */
export function getTextChapters(bookId: string, origin?: DomainActor): Promise<readonly ChapterMeta[]> {
  return getBookTextChapters(bookId, origin);
}

/** One extracted chapter's text and layout, as asked; undefined when the book has no such chapter. */
export const readTextChapter = readBookTextChapter;

/**
 * The source documents a reading fence admits: every extracted chapter through
 * `throughChapterIndex`, inclusive. No ceiling means no fence (undefined); a
 * negative one admits nothing.
 */
export async function chapterHrefsThrough(
  bookId: string,
  throughChapterIndex: number | undefined,
  origin?: DomainActor,
): Promise<string[] | undefined> {
  if (throughChapterIndex === undefined) return undefined;
  return (await getTextChapters(bookId, origin))
    .slice(0, Math.max(0, throughChapterIndex + 1))
    .flatMap((chapter) => chapter.hrefs ?? []);
}

/**
 * Where a passage is in the book as it stands now, for one remembered by its
 * chapter and opening words. The words decide: they are looked for in that
 * chapter and then outwards from it, as the text may have been divided
 * otherwise since. Without words, or when the book no longer has them, the
 * passage's chapter is the place.
 */
export async function findPassage(
  { bookId, chapterIndex, quote }: { bookId: string; chapterIndex: number; quote?: string },
  origin?: DomainActor,
): Promise<ReadingTarget> {
  const chapters = await getTextChapters(bookId, origin);
  if (quote) {
    const away = (index: number) => Math.abs(index - chapterIndex);
    for (const { index } of chapters.toSorted((a, b) => away(a.index) - away(b.index))) {
      const text = (await readTextChapter(bookId, index, { text: true, layout: false }, origin))?.text;
      const start = text?.indexOf(quote) ?? -1;
      if (start < 0) continue;
      const [range] = await rangesOfBookText(
        bookId,
        { chapterIndex: index, start, end: start + quote.length },
        undefined,
        origin,
      );
      if (range) return range;
    }
  }
  const href = chapters.find((chapter) => chapter.index === chapterIndex)?.hrefs[0];
  if (!href) throw new AppError("library/range-not-found", "The book no longer has this chapter");
  return { bookId, href };
}

/**
 * Where a reader CFI (a viewport or a selection) lies in the book's extracted
 * text; null when the text is not ready or cannot place it. A host read beside
 * `getTextChapters`, not part of the queries plugins are granted.
 */
export function locateExtractedText(
  bookId: string,
  target: { cfi: string; textQuote?: import("@read-aware/core").ReadingTextQuote },
  signal?: AbortSignal,
  origin?: DomainActor,
): Promise<import("@read-aware/core").BookTextLocation | null> {
  return locateBookText(bookId, target, signal, origin);
}

export type LibraryQueries = {
  books: {
    list(): Promise<BookSummary[]>;
    listFormats(): Promise<import("@read-aware/core").BookFormatCapability[]>;
    listDuplicates(
      query?: import("@read-aware/core").DuplicateBookQuery,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").DuplicateBookPage>;
    previewMerge(bookId: string, signal?: AbortSignal): Promise<import("@read-aware/core").BookMergePreview | null>;
    resolveId(bookId: string, signal?: AbortSignal): Promise<string | null>;
    listRemovalCleanup(query?: BookRemovalCleanupQuery): Promise<BookRemovalCleanupPage>;
    get(bookId: string): Promise<BookSummary | null>;
    getToc(bookId: string): Promise<ChapterRef[]>;
    getTextState(bookId: string): Promise<BookTextSnapshot>;
    getEnrichment(bookId: string, signal?: AbortSignal): Promise<import("@read-aware/core").BookEnrichmentSnapshot>;
    getContentState(bookId: string, signal?: AbortSignal): Promise<import("@read-aware/core").BookContentState>;
    listTextTaskHistory(
      bookId: string,
      query?: import("@read-aware/core").BookTextTaskHistoryQuery,
    ): Promise<import("@read-aware/core").BookTextTaskHistoryPage>;
    getTextTask(bookId: string, taskId: string): Promise<BookTextTaskSnapshot>;
    listTextTasks(bookId: string): Promise<BookTextTaskSnapshot[]>;
    getChapterText(bookId: string, chapterIndex: number): Promise<string | null>;
    getNavigationToc(bookId: string, signal?: AbortSignal): Promise<BookNavigationToc>;
    listNavigationTargets(
      input: import("@read-aware/core").BookNavigationTargetsQuery,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").BookNavigationTargetsPage>;
    searchLocations(
      input: BookLocationSearch,
      signal?: AbortSignal,
      allowedHrefs?: readonly string[],
    ): Promise<BookLocationSearchPage>;
    readRange(
      input: import("@read-aware/core").BookRangeQuery,
      signal?: AbortSignal,
      allowedHrefs?: readonly string[],
    ): Promise<import("@read-aware/core").BookRangePage>;
    listReferences(
      input: import("@read-aware/core").BookReferencesQuery,
      signal?: AbortSignal,
      allowedHrefs?: readonly string[],
    ): Promise<import("@read-aware/core").BookReferencesPage>;
    listImages(
      input: import("@read-aware/core").BookImagesQuery,
      signal?: AbortSignal,
      allowedHrefs?: readonly string[],
    ): Promise<import("@read-aware/core").BookImagesPage>;
    readReference(
      input: import("@read-aware/core").BookReferenceQuery,
      signal?: AbortSignal,
      allowedHrefs?: readonly string[],
    ): Promise<import("@read-aware/core").BookReferencePreview>;
    searchText(input: BookTextSearch, signal?: AbortSignal): Promise<BookTextHit[]>;
    /** Resolved descriptive metadata with every source's candidate, tags and rating. */
    getMetadata(bookId: string): Promise<import("@read-aware/core").BookMetadataRecord | null>;
    listMetadata(
      query: import("@read-aware/core").BookMetadataListQuery,
    ): Promise<import("@read-aware/core").BookMetadataValues[]>;
  };
  tags: {
    list(): Promise<import("@read-aware/core").TagSummary[]>;
  };
  collections: {
    list(): Promise<CollectionSummary[]>;
    booksIn(collectionId: string): Promise<string[]>;
  };
};

export type LibraryCommands = {
  books: {
    prepareText(
      bookId: string,
      options?: BookTextPrepareOptions,
      access?: import("../services/resource-access").ResourceAccess,
    ): Promise<BookTextTaskSnapshot>;
    retryEnrichment(bookId: string, signal?: AbortSignal): Promise<import("@read-aware/core").BookEnrichmentReceipt>;
    mergeDuplicates(
      input: import("@read-aware/core").BookMergeRequest,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").BookMergeReceipt>;
    setTextTaskPriority(
      bookId: string,
      taskId: string,
      priority: import("@read-aware/core").BookTextPriority,
    ): Promise<BookTextTaskSnapshot>;
    pauseTextTask(bookId: string, taskId: string): Promise<BookTextTaskSnapshot>;
    resumeTextTask(bookId: string, taskId: string): Promise<BookTextTaskSnapshot>;
    cancelTextTask(bookId: string, taskId: string): Promise<BookTextTaskSnapshot>;
    importBook(
      input: {
        fileName: string;
        data: ArrayBuffer | Uint8Array;
      },
      signal?: AbortSignal,
    ): Promise<BookSummary>;
    editMetadata(bookId: string, patch: { title?: string; author?: string }): Promise<void>;
    /** Set (null = explicitly empty) or reset the user's value of descriptive fields. */
    editFields(
      bookId: string,
      change: { fields?: Record<string, unknown>; reset?: string[] },
    ): Promise<import("@read-aware/core").BookMetadataRecord | null>;
    /** Add and remove tags on any number of books in one commit. */
    changeTags(bookIds: string[], change: { add?: string[]; remove?: string[] }): Promise<void>;
    /** One edit (fields, tags, rating) applied to every book of `bookIds` in a single commit. */
    editMany(bookIds: string[], edit: import("./library-metadata").BooksEdit): Promise<void>;
    rate(bookId: string, rating: number | null): Promise<void>;
    /** The picked image becomes the book's own cover (`library/invalid-cover` when it is none). */
    chooseCover(bookId: string, image: PickedImage): Promise<void>;
    /** Back to the automatic cover: the file's, else a metadata provider's. */
    resetCover(bookId: string): Promise<void>;
    setStarred(bookId: string, starred: boolean): Promise<void>;
    remove(bookId: string): Promise<void>;
    removeMany(bookIds: string[]): Promise<BookRemovalReceipt>;
    retryRemovalCleanup(bookIds: string[]): Promise<BookFileReleaseReceipt>;
    addVirtualBook(input: {
      title: string;
      author?: string;
      binding: import("../features/plugins/lib/virtual-books").VirtualBookBinding;
    }): Promise<BookSummary>;
    updateVirtualBookTitle(bookId: string, title: string, author?: string): Promise<void>;
  };
  tags: {
    /** Rename on every book; renaming onto an existing tag merges them. */
    rename(from: string, to: string): Promise<void>;
    remove(name: string): Promise<void>;
  };
  collections: {
    create(name: string): Promise<CollectionSummary>;
    rename(collectionId: string, name: string): Promise<void>;
    /** The reader opened the collection on the shelf. */
    open(collectionId: string): Promise<void>;
    remove(collectionId: string): Promise<void>;
    assignBooks(bookIds: string[], collectionId: string | null): Promise<void>;
  };
};

export type LibraryDomain = {
  queries: LibraryQueries;
  commands: LibraryCommands;
  events: {
    observeInvalidation(handler: (event: import("@read-aware/core").ProjectionInvalidation) => unknown): () => void;
    subscribe: DomainEventSubscribe<(typeof LIBRARY_EVENTS)[number]>;
    observeTextTask(bookId: string, taskId: string, listener: (snapshot: BookTextTaskSnapshot) => unknown): () => void;
    observeEnrichment(
      bookId: string,
      listener: (event: import("@read-aware/core").BookEnrichmentObservation) => unknown,
    ): () => void;
    observeContentState(
      bookId: string,
      listener: (event: import("@read-aware/core").BookContentObservation) => unknown,
    ): () => void;
  };
};

const agentTextTasks = createBookTextTaskOwner(undefined, "agent");
/** Host composition only; uses the same Agent task owner as actual preparation. */
export const agentTextPreparationConditions = (bookId: string, options: BookTextPrepareOptions, signal?: AbortSignal) =>
  agentTextTasks.conditions(bookId, options, signal);

// Host composition for the Agent; the library surface plugins receive has none of these.

/** Search the texts stored on this device, of the shelf or of the books named, and say what that covered. */
export const searchShelfBooks = (input: ShelfTextSearch, signal?: AbortSignal): Promise<ShelfTextSearchResult> =>
  searchShelfText({ searchShelf: searchShelfTexts }, input, signal);
export { getLibraryCounts } from "../features/library/lib/library-db";
/** The books of these ids that are in the library, in the order asked. */
export async function getBookSummaries(bookIds: readonly string[]): Promise<BookSummary[]> {
  const books = new Map((await getBookRecords([...new Set(bookIds)])).map((book) => [book.id, book]));
  return bookIds.flatMap((bookId) => {
    const book = books.get(bookId);
    return book ? [toBookSummary(book)] : [];
  });
}

export function createLibraryDomain(
  origin: DomainActor,
  lifetime?: AbortSignal,
  trackCleanup?: (work: Promise<void>) => void,
  owners: DomainActorOwners = {},
): LibraryDomain {
  const textTasks = (owners.textTasks ??=
    actorOrigin(origin) === "agent" ? agentTextTasks : createBookTextTaskOwner(lifetime, origin, trackCleanup));
  const textSearch: BookTextSearchSource = {
    search: (bookId, input, signal) => searchBookTextChapters(bookId, input, signal, origin),
    searchShelf: searchShelfTexts,
  };
  const queries: LibraryQueries = {
    books: {
      getNavigationToc: getBookNavigationToc,
      listNavigationTargets: listBookNavigationTargets,
      listFormats: listBookFormats,
      listDuplicates: (query, signal) => listDuplicateBooks(query, signal ?? lifetime),
      previewMerge: (bookId, signal) => previewBookMerge(bookId, signal ?? lifetime),
      resolveId: (bookId, signal) => resolveMergedBook(bookId, signal ?? lifetime),
      listRemovalCleanup: listLibraryRemovalCleanup,
      getTextState: getBookTextSnapshot,
      getEnrichment: (bookId, signal) => getBookEnrichment(bookId, signal ?? lifetime),
      getContentState: (bookId, signal) => getBookContentState(bookId, signal ?? lifetime),
      listTextTaskHistory: (bookId, query) => textTasks.listHistory(bookId, query),
      getTextTask: async (bookId, taskId) => textTasks.get(bookId, taskId),
      listTextTasks: async (bookId) => textTasks.list(bookId),
      searchLocations: searchBookLocations,
      readRange: readBookRange,
      listReferences: listBookReferences,
      listImages: listBookImages,
      readReference: readBookReference,
      searchText: (input, signal) => searchBookText(textSearch, input, signal ?? lifetime),
      list: async () => (await listLibraryBooks()).map(toBookSummary),
      get: async (bookId) => {
        const book = await getBookRecord(String(bookId));
        return book ? toBookSummary(book) : null;
      },
      getToc: async (bookId) =>
        (await getTextChapters(bookId, origin)).map<ChapterRef>((chapter) => ({
          index: chapter.index,
          title: chapter.title,
          chars: chapter.chars,
        })),
      getChapterText: async (bookId, chapterIndex) => {
        const index = Number(chapterIndex);
        if (!Number.isSafeInteger(index) || index < 0) return null;
        return (await readTextChapter(bookId, index, { text: true, layout: false }, origin))?.text ?? null;
      },
      getMetadata: (bookId) => getBookMetadata(String(bookId)),
      listMetadata: listBookMetadata,
    },
    tags: { list: listTags },
    collections: {
      list: async () =>
        (await listCollections()).map((collection) => ({
          id: collection.id,
          name: collection.name,
          createdAt: collection.createdAt,
        })),
      booksIn: async (collectionId) =>
        (await listLibraryBooks()).filter((book) => book.collectionId === String(collectionId)).map((book) => book.id),
    },
  };

  const commands: LibraryCommands = {
    books: {
      prepareText: (bookId, options, access) => textTasks.start(bookId, options, origin, access),
      mergeDuplicates: (input, signal) => mergeDuplicateBooks(input, origin, signal ?? lifetime),
      retryEnrichment: (bookId, signal) => retryBookEnrichment(bookId, origin, signal ?? lifetime),
      setTextTaskPriority: async (bookId, taskId, priority) => textTasks.setPriority(bookId, taskId, priority, origin),
      pauseTextTask: async (bookId, taskId) => textTasks.pause(bookId, taskId, origin),
      resumeTextTask: async (bookId, taskId) => textTasks.resume(bookId, taskId, origin),
      cancelTextTask: async (bookId, taskId) => textTasks.cancel(bookId, taskId, origin),
      importBook: async (input, signal) => {
        const inputSignal = signal && lifetime ? AbortSignal.any([signal, lifetime]) : (signal ?? lifetime);
        inputSignal?.throwIfAborted();
        const file = new File([input.data], String(input.fileName));
        const outcome = await importBook(
          { kind: "file", file },
          { t: i18n.getFixedT(null, "shelf"), origin, signal: inputSignal },
        );
        if (outcome.status === "imported") announceBooksChanged([outcome.book.id], origin);
        return toBookSummary(outcome.book);
      },
      editMetadata: async (bookId, patch) => {
        await updateBookMetadata(String(bookId), { title: patch.title, author: patch.author }, origin);
        announceBooksChanged([String(bookId)], origin);
      },
      editFields: async (bookId, change) => {
        const record = await editBookMetadataFields(String(bookId), change, origin);
        announceBooksChanged([String(bookId)], origin);
        return record;
      },
      changeTags: async (bookIds, change) => {
        await changeBookTags(bookIds.map(String), change, origin);
        announceBooksChanged(bookIds.map(String), origin);
      },
      editMany: async (bookIds, edit) => {
        await editBooks(bookIds.map(String), edit, origin);
        announceBooksChanged(bookIds.map(String), origin);
      },
      chooseCover: async (bookId, image) => {
        await chooseBookCover(String(bookId), image, origin);
        announceBooksChanged([String(bookId)], origin);
      },
      resetCover: async (bookId) => {
        await resetBookCover(String(bookId), origin);
        announceBooksChanged([String(bookId)], origin);
      },
      rate: async (bookId, rating) => {
        await rateBook(String(bookId), rating, origin);
        announceBooksChanged([String(bookId)], origin);
      },
      setStarred: async (bookId, starred) => {
        await setLibraryBookStarred(String(bookId), starred === true, origin);
        announceBooksChanged([String(bookId)], origin);
      },
      // Removal announces each book it took out (`book-removed`).
      remove: async (bookId) => {
        await removeLibraryBook(String(bookId), origin);
      },
      removeMany: (bookIds) => removeLibraryBooks(bookIds, origin),
      retryRemovalCleanup: retryLibraryBookFileRelease,
      addVirtualBook: async (input) => {
        const book = await addVirtualLibraryBook(
          { title: String(input.title), author: input.author, binding: input.binding },
          origin,
          lifetime,
        );
        announceBooksChanged([book.id], origin);
        return toBookSummary(book);
      },
      updateVirtualBookTitle: async (bookId, title, author) => {
        await updateVirtualLibraryBookTitle(String(bookId), String(title), author, origin);
        announceBooksChanged([String(bookId)], origin);
      },
    },
    tags: {
      rename: async (from, to) => {
        await renameTag(String(from), String(to), origin);
        announceLibraryChanged(origin);
      },
      remove: async (name) => {
        await removeTag(String(name), origin);
        announceLibraryChanged(origin);
      },
    },
    collections: {
      create: async (name) => {
        const collection = await createCollection(String(name), origin);
        announceCollectionsChanged(origin);
        return { id: collection.id, name: collection.name, createdAt: collection.createdAt };
      },
      rename: async (collectionId, name) => {
        await renameCollection(String(collectionId), String(name), origin);
        announceCollectionsChanged(origin);
      },
      open: async (collectionId) => {
        await markCollectionOpened(String(collectionId), origin);
        announceCollectionsChanged(origin);
      },
      remove: async (collectionId) => {
        await deleteCollection(String(collectionId), origin);
        announceLibraryChanged(origin);
      },
      assignBooks: async (bookIds, collectionId) => {
        await setBooksCollection(bookIds.map(String), collectionId == null ? null : String(collectionId), origin);
        announceBooksChanged(bookIds.map(String), origin);
      },
    },
  };

  return {
    queries,
    commands,
    events: {
      observeInvalidation: (handler) => observeLibraryInvalidation(handler, lifetime, origin),
      subscribe: domainSubscribe(LIBRARY_EVENTS, actorOrigin(origin)),
      observeTextTask: (bookId, taskId, listener) => textTasks.observe(bookId, taskId, listener, origin),
      observeEnrichment: createEnrichmentObserver(lifetime, origin),
      observeContentState: createContentStateObserver(lifetime, undefined, origin),
    },
  };
}
