/**
 * bookId 参数的统一解析。模型时不时会传 "current"/"this"/"当前" 这类字面量
 * 而不是省略参数——语义明确，宽容处理成"当前书"，别报错烧一轮重试。
 * 每个内置工具的参数都先过 `withCurrentBook`，工具自己拿到的已是真实 id。
 */
import { AppError, type Id } from "@read-aware/core";
import type { BookOverview, RuntimeDeps } from "../ports";
import type { ThreadScope } from "../thread-scope";

const CURRENT_BOOK_ALIASES = new Set([
  "current",
  "current-book",
  "current_book",
  "this",
  "this-book",
  "this_book",
  "当前",
  "当前书",
  "本书",
  "这本书",
]);

/** "current" 等占位值归一为 undefined（走默认书）；其余原样返回。 */
export function normalizeBookIdParam(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  return CURRENT_BOOK_ALIASES.has(trimmed.toLowerCase()) ? undefined : trimmed;
}

/** 书线程默认当前书；全局线程必须显式给出真实 bookId。 */
export function resolveBookId(scope: ThreadScope, raw?: string): Id {
  const target = (normalizeBookIdParam(raw) ?? (scope.kind === "book" ? scope.bookId : undefined)) as Id | undefined;
  if (!target) throw new Error("bookId is required in the global thread");
  return target;
}

/** Whether a raw, unvalidated bookId argument names the book of a book thread. */
export function isCurrentBookArg(scope: ThreadScope, raw: unknown): boolean {
  if (scope.kind !== "book") return false;
  return (normalizeBookIdParam(typeof raw === "string" ? raw : undefined) ?? scope.bookId) === scope.bookId;
}

/** The raw bookId inside a nested descriptor argument (a range, image or reference). */
export function nestedBookIdArg(args: Record<string, unknown>, key: string): unknown {
  const nested = args[key];
  return typeof nested === "object" && nested !== null ? (nested as Record<string, unknown>).bookId : undefined;
}

/**
 * A call's arguments with every `bookId` and `bookIds`, at any depth, naming a
 * book outright: an alias is the conversation's own book, and a blank one is as
 * good as absent. A global conversation has no such book, and says so rather
 * than answering for the whole shelf.
 */
export function withCurrentBook(scope: ThreadScope, args: unknown): unknown {
  const named = (raw: unknown) => {
    if (typeof raw !== "string" || !CURRENT_BOOK_ALIASES.has(raw.trim().toLowerCase())) return raw;
    if (scope.kind === "book") return scope.bookId;
    throw new AppError(
      "library/book-not-found",
      `This conversation is not about one book, so "${raw.trim()}" names none. Pass an id from list_books.`,
    );
  };
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) => {
        if (key === "bookId") return typeof item === "string" && !item.trim() ? [] : [[key, named(item)]];
        if (key === "bookIds" && Array.isArray(item)) return [[key, item.map(named)]];
        return [[key, walk(item)]];
      }),
    );
  };
  return walk(args);
}

const unknownBook = (bookId: string) =>
  new AppError(
    "library/book-not-found",
    `Unknown book: ${bookId}. Ids come from list_books; never guess one from a title, and in a book conversation omit bookId for its own book.`,
  );

/** The shelf's book of this id. An id nothing has is a mistake to correct, never an empty answer. */
export async function shelfBook(deps: Pick<RuntimeDeps, "library">, bookId: string): Promise<BookOverview> {
  const book = await deps.library.getBook(bookId as Id);
  if (!book) throw unknownBook(bookId);
  return book;
}

/** Refuses ids no book has, for a tool that only reads by them. A conversation's own book needs no asking. */
export async function requireShelfBooks(
  scope: ThreadScope,
  deps: Pick<RuntimeDeps, "library">,
  ...bookIds: (string | undefined)[]
): Promise<void> {
  const named = [...new Set(bookIds)].filter(
    (id): id is string => id !== undefined && !(scope.kind === "book" && id === scope.bookId),
  );
  if (!named.length) return;
  const shelf = new Set<string>((await deps.library.getBooks(named as Id[])).map((book) => book.id));
  const missing = named.filter((id) => !shelf.has(id));
  if (missing.length) throw unknownBook(missing.join(", "));
}
