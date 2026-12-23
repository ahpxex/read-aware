import type { AgentTool } from "@earendil-works/pi-agent-core";
import { AppError, errorCode, type Id } from "@read-aware/core";
import type { RuntimeDeps } from "../ports";
import type { ThreadScope } from "../thread-scope";
import { threadScopeKey } from "../thread-scope";
import { normalizeBookIdParam, resolveBookId } from "./current-book";
import { presentBookStats, presentStatsOverview } from "./format-stats";
import { pageOf } from "./paging";
import { textResult } from "./tool-result";
import { requestUserInteraction } from "./user-interaction";
import { buildDeleteBooksTool, buildListBookRemovalCleanupTool } from "./delete-books";
import { buildExportBookFilesTool } from "./export-book-files";
import { buildReadingTimeTool } from "./reading-time";
import { buildReadingInsightsTool } from "./reading-insights";
import { arr, bool, int, nul, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";

/** Books one update may name; each is its own committed change. */
const MAX_BOOKS_PER_UPDATE = 100;

export function buildShelfTools(scope: ThreadScope, deps: RuntimeDeps): AgentTool[] {
  const listCollections: AgentTool = {
    name: "list_collections",
    label: "List collections",
    description:
      "List the user's shelf collections with how many books each holds: {collections,total,nextOffset}. list_books(collectionId) gives a collection's books.",
    parameters: obj({ offset: opt(int({ minimum: 0 })) }),
    execute: async (_id, params) => {
      const [collections, counts] = await Promise.all([deps.library.listCollections(), deps.library.countBooks()]);
      const { page, ...rest } = pageOf(
        collections.map((collection) => ({ ...collection, bookCount: counts.collections[collection.id] ?? 0 })),
        params as { offset?: number },
      );
      return textResult({ collections: page, ...rest });
    },
  };

  const getReadingStats: AgentTool = {
    name: "get_reading_stats",
    label: "Reading stats",
    description:
      "Get SETTLED reading history and progress, with durations already formatted for the reader. For current time including unfinished sessions, use query_reading_stats(request.operation=time) instead. Quote formatted durations as given. Call only for reading time, streaks, or progress, not content questions. With bookId returns that book; otherwise the whole-shelf aggregate with a page of the books that have been read or started: {overview,books,total,nextOffset}, last read first, or sort=time for the longest read first. Books never opened are left out. In a book thread defaults to the current book; allBooks=true requests the aggregate.",
    parameters: obj({
      bookId: opt(str()),
      allBooks: opt(bool({ description: "Return the whole-shelf aggregate even in a book thread" })),
      sort: opt(oneOf(["recent", "time"], { description: "Order of the books in the whole-shelf answer" })),
      offset: opt(int({ minimum: 0 })),
      limit: opt(int({ minimum: 1, maximum: 100, description: "Books per page, default 20" })),
    }),
    execute: async (_id, params) => {
      const {
        bookId,
        allBooks = false,
        sort = "recent",
        offset,
        limit = 20,
      } = params as { bookId?: string; allBooks?: boolean; sort?: "recent" | "time"; offset?: number; limit?: number };
      const target = allBooks
        ? undefined
        : (normalizeBookIdParam(bookId) ?? (scope.kind === "book" ? String(scope.bookId) : undefined));
      if (target) {
        const stats = await deps.library.getBookStats(target as Id);
        if (stats) return textResult(presentBookStats(stats));
        // 书在架上但从未读过 ≠ 未知书：给模型可转述的事实，而不是误导性报错
        const book = await deps.library.getBook(target as Id);
        if (!book) throw new Error(`unknown book: ${target}`);
        return textResult({
          bookId: target,
          status: book.status,
          totalReadingTime: "0m",
          activeDays: 0,
          note: "No reading time has been recorded for this book yet.",
        });
      }
      const [overview, books] = await Promise.all([deps.library.getStatsOverview(), deps.library.listBookStats()]);
      const read = books
        .filter((book) => book.totalMs > 0 || book.status !== "unread")
        .sort(
          (a, b) =>
            (sort === "time" ? b.totalMs - a.totalMs : 0) || (b.lastReadAt ?? "").localeCompare(a.lastReadAt ?? ""),
        );
      const { page, ...rest } = pageOf(read, { offset, limit });
      return textResult({ overview: presentStatsOverview(overview), books: page.map(presentBookStats), ...rest });
    },
  };

  const updateBook: AgentTool = {
    name: "update_book",
    label: "Update book",
    description:
      scope.kind === "global"
        ? "Update shelf books when the user explicitly asks: change one book's title or author, star or unstar, mark finished or back to reading, rate it (0.5-5 stars in half stars; null clears). Pass only the fields the user asked to change. For several books at once pass bookIds (up to 100) with starred, finished and/or rating; the receipt lists what each book now has and which failed. Titles and authors change one book at a time; other descriptive information goes through edit_book_metadata."
        : "Update this book when the user explicitly asks: change title/author, star or unstar it, mark it finished or back to reading, rate it (0.5-5 stars in half stars; null clears). Pass only the fields the user asked to change. bookId defaults to the current book; other descriptive information goes through edit_book_metadata.",
    parameters: obj({
      bookId: opt(str()),
      ...(scope.kind === "global"
        ? {
            bookIds: opt(
              arr(str({ minLength: 1, maxLength: 256 }), {
                minItems: 1,
                maxItems: MAX_BOOKS_PER_UPDATE,
                description: "Several books to star/unstar, mark finished or rate together; do not combine with bookId",
              }),
            ),
          }
        : {}),
      title: opt(str({ description: "New title" })),
      author: opt(str({ description: "New author" })),
      starred: opt(bool({ description: "Add to / remove from favorites" })),
      finished: opt(bool({ description: "Mark finished, or false to resume reading" })),
      rating: opt(
        union([num({ minimum: 0.5, maximum: 5, multipleOf: 0.5 }), nul()], {
          description: "The user's rating in stars; null clears it",
        }),
      ),
    }),
    executionMode: "sequential",
    execute: async (_id, params, signal) => {
      const { bookId, bookIds, title, author, starred, finished, rating } = params as {
        bookId?: string;
        bookIds?: string[];
        title?: string;
        author?: string;
        starred?: boolean;
        finished?: boolean;
        rating?: number | null;
      };
      if (
        title === undefined &&
        author === undefined &&
        starred === undefined &&
        finished === undefined &&
        rating === undefined
      ) {
        throw new Error("pass at least one of title, author, starred, finished, rating");
      }
      const normalizedTitle = title?.trim();
      if (title !== undefined && !normalizedTitle) {
        throw new AppError("ui/invalid-target", "Book title must not be blank");
      }
      if (bookIds !== undefined) {
        if (scope.kind !== "global" || bookId !== undefined)
          throw new AppError("ui/invalid-target", "Pass either bookId or bookIds");
        if (title !== undefined || author !== undefined)
          throw new AppError("ui/invalid-target", "Titles and authors change one book at a time");
        const targets = [...new Set(bookIds)] as Id[];
        const shelf = new Set((await deps.library.getBooks(targets)).map((book) => book.id));
        const unknown = targets.filter((id) => !shelf.has(id));
        // Nothing is written when any named book does not exist.
        if (unknown.length) throw new AppError("library/book-not-found", `Unknown book IDs: ${unknown.join(", ")}`);
        const failed: Array<{ bookId: string; errorCode: string }> = [];
        for (const target of targets) {
          signal?.throwIfAborted();
          try {
            if (starred !== undefined) await deps.library.setBookStarred(target, starred);
            if (finished !== undefined) await deps.library.setBookFinished(target, finished);
            if (rating !== undefined) await deps.library.rateBook(target, rating);
          } catch (error) {
            // One book's failure does not undo the others; the receipt names it.
            deps.log?.warn("shelf update failed for a book", error);
            failed.push({ bookId: target, errorCode: errorCode(error) ?? "internal" });
          }
        }
        const saved = new Map((await deps.library.getBooks(targets)).map((book) => [book.id, book]));
        const books = targets.map((target) => {
          const book = saved.get(target);
          return {
            bookId: target,
            ...(starred !== undefined ? { starred: book?.starred ?? false } : {}),
            ...(finished !== undefined ? { finished: book?.status === "finished" } : {}),
            ...(rating !== undefined ? { rating: book?.rating ?? null } : {}),
          };
        });
        return textResult({
          updated: books.filter(
            (book) =>
              (starred === undefined || book.starred === starred) &&
              (finished === undefined || book.finished === finished) &&
              (rating === undefined || book.rating === rating),
          ).length,
          requested: targets.length,
          books,
          ...(failed.length ? { failed } : {}),
        });
      }
      const target = resolveBookId(scope, bookId);
      if (!(await deps.library.getBook(target))) throw new Error(`unknown book: ${target}`);
      if (title !== undefined || author !== undefined) {
        await deps.library.editBookMetadata(target, { title: normalizedTitle, author: author?.trim() });
      }
      if (starred !== undefined) await deps.library.setBookStarred(target, starred);
      if (finished !== undefined) await deps.library.setBookFinished(target, finished);
      if (rating !== undefined) await deps.library.rateBook(target, rating);
      const saved = await deps.library.getBook(target);
      if (!saved) throw new AppError("reader/book-not-found", "Book was removed while updating");
      return textResult({
        updated:
          (title === undefined || saved.title === normalizedTitle) &&
          (author === undefined || saved.author === author.trim()) &&
          (starred === undefined || saved.starred === starred) &&
          (finished === undefined || (saved.status === "finished") === finished) &&
          (rating === undefined || (saved.rating ?? null) === rating),
        bookId: target,
        ...(title !== undefined ? { title: saved.title } : {}),
        ...(author !== undefined ? { author: saved.author } : {}),
        ...(starred !== undefined ? { starred: saved.starred } : {}),
        ...(finished !== undefined ? { finished: saved.status === "finished" } : {}),
        ...(rating !== undefined ? { rating: saved.rating ?? null } : {}),
      });
    },
  };

  const manageCollection: AgentTool = {
    name: "manage_collection",
    label: "Manage collections",
    description:
      "Create, rename, or fill shelf collections. action=create needs name; action=rename needs collectionId + name; action=assign needs bookIds + collectionId (null collectionId removes the books from any collection). Deleting a collection is a separate tool.",
    parameters: obj({
      action: oneOf(["create", "rename", "assign"], {
        description: "Which collection operation to perform",
      }),
      name: opt(str({ description: "Collection name (create / rename)" })),
      collectionId: opt(
        union([str(), nul()], {
          description: "Target collection (rename / assign); null in assign ungroups the books",
        }),
      ),
      bookIds: opt(arr(str(), { minItems: 1, maxItems: 100, description: "Books to assign" })),
    }),
    executionMode: "sequential",
    execute: async (_id, params) => {
      const {
        action,
        name: rawName,
        collectionId,
        bookIds,
      } = params as {
        action: "create" | "rename" | "assign";
        name?: string;
        collectionId?: string | null;
        bookIds?: string[];
      };
      if (action === "create") {
        const name = rawName?.trim();
        if (!name) throw new Error("create requires a non-empty name");
        return textResult(await deps.library.createCollection(name));
      }
      if (action === "rename") {
        const name = rawName?.trim();
        if (!name) throw new Error("rename requires a non-empty name");
        if (typeof collectionId !== "string") throw new Error("rename requires collectionId");
        const collection = (await deps.library.listCollections()).find((entry) => String(entry.id) === collectionId);
        if (!collection) throw new Error(`unknown collection: ${collectionId}`);
        await deps.library.renameCollection(collectionId, name);
        return textResult({ updated: true, collectionId, name });
      }
      if (!bookIds?.length) throw new Error("assign requires bookIds");
      if (collectionId === undefined) {
        throw new Error("assign requires collectionId (null to ungroup)");
      }
      const uniqueBookIds = [...new Set(bookIds)] as Id[];
      const knownBooks = new Set((await deps.library.getBooks(uniqueBookIds)).map((book) => String(book.id)));
      const unknown = uniqueBookIds.filter((bookId) => !knownBooks.has(String(bookId)));
      if (unknown.length) throw new Error(`unknown book(s): ${unknown.join(", ")}`);
      if (
        collectionId !== null &&
        !(await deps.library.listCollections()).some((collection) => String(collection.id) === collectionId)
      ) {
        throw new Error(`unknown collection: ${collectionId}`);
      }
      await deps.library.assignBooksToCollection(uniqueBookIds, collectionId);
      return textResult({ updated: true, bookIds: uniqueBookIds, collectionId });
    },
  };

  const deleteBook: AgentTool = {
    name: "delete_book",
    label: "Delete book",
    description:
      "Permanently remove a book and its imported source file. The host ALWAYS asks the user for permission before deletion; never ask separately or claim success before this tool returns. bookId defaults to the current book.",
    parameters: obj({ bookId: opt(str()) }),
    executionMode: "sequential",
    execute: async (toolCallId, params, signal, onUpdate) => {
      const target = resolveBookId(scope, (params as { bookId?: string }).bookId);
      const book = await deps.library.getBook(target);
      if (!book) throw new Error(`unknown book: ${target}`);
      const { answer, details } = await requestUserInteraction({
        deps,
        toolCallId,
        threadKey: threadScopeKey(scope),
        request: { kind: "permission", action: "delete-book", subject: book.title },
        signal,
        onUpdate,
      });
      const approved = !answer.cancelled && answer.optionId === "approve";
      if (!approved) return { ...textResult({ deleted: false, reason: "User declined." }), details };
      await deps.library.removeBook(target);
      return { ...textResult({ deleted: true, bookId: target, title: book.title }), details };
    },
  };

  const deleteCollection: AgentTool = {
    name: "delete_collection",
    label: "Delete collection",
    description:
      "Delete a shelf collection; its books stay on the shelf ungrouped. The host ALWAYS asks the user for permission before deletion.",
    parameters: obj({ collectionId: str() }),
    executionMode: "sequential",
    execute: async (toolCallId, params, signal, onUpdate) => {
      const { collectionId } = params as { collectionId: string };
      const collection = (await deps.library.listCollections()).find((entry) => String(entry.id) === collectionId);
      if (!collection) throw new Error(`unknown collection: ${collectionId}`);
      const { answer, details } = await requestUserInteraction({
        deps,
        toolCallId,
        threadKey: threadScopeKey(scope),
        request: {
          kind: "permission",
          action: "delete-collection",
          subject: collection.name,
        },
        signal,
        onUpdate,
      });
      const approved = !answer.cancelled && answer.optionId === "approve";
      if (!approved) return { ...textResult({ deleted: false, reason: "User declined." }), details };
      await deps.library.removeCollection(collectionId);
      return { ...textResult({ deleted: true, collectionId }), details };
    },
  };

  if (scope.kind === "book") {
    return [
      getReadingStats,
      buildReadingTimeTool(scope, deps),
      buildReadingInsightsTool(scope, deps),
      updateBook,
      deleteBook,
      buildExportBookFilesTool(scope, deps),
    ];
  }

  return [
    listCollections,
    getReadingStats,
    buildReadingTimeTool(scope, deps),
    buildReadingInsightsTool(scope, deps),
    updateBook,
    manageCollection,
    deleteBook,
    buildDeleteBooksTool(scope, deps),
    buildExportBookFilesTool(scope, deps),
    buildListBookRemovalCleanupTool(deps),
    deleteCollection,
  ];
}
