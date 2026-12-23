/**
 * LibraryPort — the agent's BookOverview is a composition of two canonical
 * domain read models (BookSummary x BookStats), joined from Library and
 * Reading. Field names and semantics stay canonical (progressPercent 0..100).
 */
import type { BookOverview, LibraryPort } from "@read-aware/agent";
import type { BookStats, BookSummary, Id } from "@read-aware/core";
import { createDomainApi } from "@/domain";
import { getBookSummaries, getLibraryCounts } from "@/domain/library";
import { getBookStatsFor } from "@/domain/reading";
import { classifyBookIfUnclassified } from "@/domain/book-classification";
import { checkBookFiles, exportBookOriginals } from "@/features/library";
import { agentBookImportTasks } from "@/domain/library-import-tasks";
import { inspectResourceBook } from "@/domain/book-inspection";
import { agentResources } from "@/services/resources";
import { metadataProviders } from "@/domain/metadata-providers";

function toOverview(book: BookSummary, state: BookStats | undefined): BookOverview {
  return {
    id: book.id as Id,
    title: book.title,
    author: book.author,
    format: book.format,
    starred: book.starred,
    collectionId: book.collectionId,
    progressPercent: state?.progressPercent,
    status: state?.status,
    narrativity: book.narrativity,
    spoilerSensitive: book.spoilerSensitive ?? undefined,
    sourcePath: book.sourcePath,
    fileName: book.fileName,
    fileSize: book.fileSize,
    fileOnDevice: book.fileOnDevice,
    annotationCount: book.annotationCount,
    rating: book.rating,
    tags: book.tags,
    series: book.series,
    seriesIndex: book.seriesIndex,
    authorSort: book.authorSort,
    addedAt: book.addedAt,
    updatedAt: book.updatedAt,
    lastOpenedAt: book.lastOpenedAt,
  };
}

export function createLibraryPort(): LibraryPort {
  const { library, reading } = createDomainApi("agent");

  const listOverviews = async (): Promise<BookOverview[]> => {
    const [summaries, states] = await Promise.all([library.queries.books.list(), reading.queries.stats.list()]);
    const stateByBook = new Map(states.map((state) => [state.bookId, state]));
    return summaries.map((book) => toOverview(book, stateByBook.get(book.id)));
  };

  return {
    listBooks: listOverviews,
    listBookFormats: library.queries.books.listFormats,
    inspectResource: (threadKey, id, signal) => inspectResourceBook(agentResources(threadKey), id, signal),
    listDuplicates: library.queries.books.listDuplicates,
    previewMerge: library.queries.books.previewMerge,
    mergeDuplicates: library.commands.books.mergeDuplicates,
    resolveBookId: library.queries.books.resolveId,
    getEnrichment: library.queries.books.getEnrichment,
    getContentState: library.queries.books.getContentState,
    // Host composition, like import tasks: not part of the library domain surface plugins receive.
    checkBookFiles: (bookIds, signal) => checkBookFiles(bookIds, signal),
    exportBookFiles: (bookIds, signal) => exportBookOriginals(bookIds, signal),
    retryEnrichment: library.commands.books.retryEnrichment,
    startImportResource: (threadKey, id, signal) =>
      agentBookImportTasks(threadKey).start({ kind: "resource", resourceId: id }, signal),
    getImportTask: (threadKey, id, waitMs, signal) => agentBookImportTasks(threadKey).wait(id, waitMs, signal),
    listImportTasks: async (threadKey) => agentBookImportTasks(threadKey).list(),
    cancelImportTask: async (threadKey, id) => agentBookImportTasks(threadKey).cancel(id),
    listBookRemovalCleanup: (query) => library.queries.books.listRemovalCleanup(query),
    getBook: async (bookId) => {
      const book = await library.queries.books.get(String(bookId));
      return book ? toOverview(book, (await reading.queries.stats.forBook(book.id)) ?? undefined) : undefined;
    },
    getBooks: async (bookIds) => {
      const ids = bookIds.map(String);
      const [books, states] = await Promise.all([getBookSummaries(ids), getBookStatsFor(ids)]);
      const stateByBook = new Map(states.map((state) => [state.bookId, state]));
      return books.map((book) => toOverview(book, stateByBook.get(book.id)));
    },
    countBooks: getLibraryCounts,
    listCollections: () => library.queries.collections.list(),
    getBookStats: async (bookId) => (await reading.queries.stats.forBook(String(bookId))) ?? undefined,
    listBookStats: () => reading.queries.stats.list(),
    getStatsOverview: () => reading.queries.stats.overview(),
    getReadingTime: (query) => reading.queries.stats.time(query),
    getReadingInsights: (query) => reading.queries.stats.insights(query),
    editBookMetadata: (bookId, patch) => library.commands.books.editMetadata(String(bookId), patch),
    getBookMetadata: (bookId) => library.queries.books.getMetadata(String(bookId)),
    editBookFields: (bookId, change) => library.commands.books.editFields(String(bookId), change),
    changeBookTags: (bookIds, change) => library.commands.books.changeTags(bookIds.map(String), change),
    rateBook: (bookId, rating) => library.commands.books.rate(String(bookId), rating),
    listTags: () => library.queries.tags.list(),
    renameTag: (from, to) => library.commands.tags.rename(from, to),
    removeTag: (name) => library.commands.tags.remove(name),
    // Host composition, like file checks: plugin providers are not a library domain method.
    listMetadataProviders: async () => metadataProviders().list(),
    lookUpBookMetadata: (providerId, bookId, signal) => metadataProviders().lookUp(providerId, String(bookId), signal),
    setBookStarred: (bookId, starred) => library.commands.books.setStarred(String(bookId), starred),
    setBookFinished: (bookId, finished) => reading.commands.setFinished(String(bookId), finished),
    classifyBookIfUnclassified,
    removeBook: (bookId) => library.commands.books.remove(String(bookId)),
    removeBooks: (bookIds) => library.commands.books.removeMany(bookIds),
    retryBookRemovalCleanup: (bookIds) => library.commands.books.retryRemovalCleanup(bookIds),
    createCollection: (name) => library.commands.collections.create(name),
    renameCollection: (collectionId, name) => library.commands.collections.rename(collectionId, name),
    removeCollection: (collectionId) => library.commands.collections.remove(collectionId),
    assignBooksToCollection: (bookIds, collectionId) =>
      library.commands.collections.assignBooks(bookIds.map(String), collectionId),
  };
}
