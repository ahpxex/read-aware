import { useMemo } from "react";
import { BookmarkSimple, ChatCircleDots, TextAlignLeft } from "@phosphor-icons/react";
import { foldForSearch, type Bookmark, type BookTextHit } from "@read-aware/core";
import { userDomain } from "@/domain";
import { listBookmarks } from "@/domain/bookmarks";
import { searchShelfBooks } from "@/domain/library";
import { isGlobalThreadId, openConversationAt, searchConversations, type ConversationMatch } from "@/features/ai";
import type { LibraryBook } from "@/features/library";
import type { ErrorDescription } from "@/i18n";
import { createLogger } from "@/platform/logger";
import type { CommandItem } from "../lib/build-commands";
import { foundSnippet, messageWords } from "../lib/found-snippet";
import { openTextHit } from "../lib/open-text-hit";
import { textQueries } from "../lib/text-queries";
import { useSettledSearch } from "./useSettledSearch";

const log = createLogger("command-library");

const BOOKMARK_LIMIT = 5;
const CHAT_LIMIT = 5;
const TEXT_LIMIT = 8;
/** Whole books are read for it: it waits for a longer pause in the typing than the rest. */
const TEXT_SETTLE_MS = 300;

async function findBookmarks(query: string): Promise<Bookmark[]> {
  const words = foldForSearch(query);
  return (await listBookmarks()).filter(({ name }) => foldForSearch(name).includes(words)).reverse();
}
const findChats = (query: string) => searchConversations(query, CHAT_LIMIT);
async function findTexts(query: string, signal: AbortSignal): Promise<BookTextHit[]> {
  const queries = textQueries(query);
  if (!queries.length) return [];
  const { hits } = await searchShelfBooks({ queries, limit: TEXT_LIMIT * 2 }, signal);
  // Words that are only somewhere in the same chapter are not what was typed.
  return hits.filter((hit) => hit.match === "exact");
}

const bookmarksFailed = (error: unknown) => log.warn("searching the bookmarks failed", error);
const chatsFailed = (error: unknown) => log.warn("searching the conversations failed", error);
const textsFailed = (error: unknown) => log.warn("searching the text of the books failed", error);

const icon = (Glyph: typeof BookmarkSimple) => <Glyph size={16} weight="regular" aria-hidden="true" />;

/**
 * What the library holds beside its books and the notes in them: the
 * bookmarks called so, the conversations it was said in, and the places of
 * the books themselves. Each opens where it was found. They are asked apart,
 * so what is found soon does not wait for the books to be read through.
 */
export function useLibrarySearchCommands(
  active: boolean,
  query: string,
  books: LibraryBook[],
): { items: CommandItem[]; pending: boolean; failure: ErrorDescription | null } {
  const typed = active ? query.trim() : "";
  const bookmarks = useSettledSearch(typed, findBookmarks, bookmarksFailed);
  const chats = useSettledSearch(typed, findChats, chatsFailed);
  const texts = useSettledSearch(typed, findTexts, textsFailed, TEXT_SETTLE_MS);
  // What belongs to a book that has left the library has nothing to open.
  const titles = useMemo(() => new Map(books.map((book) => [book.id, book.title])), [books]);

  const bookmarkItems = useMemo(
    () =>
      (bookmarks.found ?? [])
        .filter(({ bookId }) => titles.has(bookId))
        .slice(0, BOOKMARK_LIMIT)
        .map(
          ({ id, name, bookId, target }): CommandItem => ({
            id: `bookmark-${id}`,
            kind: "found",
            group: "bookmarks",
            title: name,
            subtitle: titles.get(bookId),
            icon: icon(BookmarkSimple),
            perform: (signal) => userDomain.reading.commands.goTo({ bookId, ...target }, signal),
          }),
        ),
    [bookmarks.found, titles],
  );
  const chatItems = useMemo(
    () =>
      (chats.found ?? []).flatMap(({ conversationId, messageId, content, title }: ConversationMatch): CommandItem[] => {
        const where = isGlobalThreadId(conversationId) ? title : titles.get(conversationId);
        if (where === undefined && !isGlobalThreadId(conversationId)) return [];
        return [
          {
            id: `chat-${conversationId}`,
            kind: "found",
            group: "chats",
            title: foundSnippet(messageWords(content), chats.foundFor),
            subtitle: where,
            icon: icon(ChatCircleDots),
            perform: (signal) => openConversationAt(conversationId, messageId, signal),
          },
        ];
      }),
    [chats.found, chats.foundFor, titles],
  );
  const textItems = useMemo(
    () =>
      (texts.found ?? [])
        .filter(({ bookId }) => titles.has(bookId))
        .slice(0, TEXT_LIMIT)
        .map(
          (hit): CommandItem => ({
            id: `text-${hit.bookId}-${hit.chapterIndex}-${hit.offset}`,
            kind: "found",
            group: "texts",
            title: foundSnippet(hit.snippet, texts.foundFor),
            subtitle: [titles.get(hit.bookId), hit.chapterTitle].filter(Boolean).join(" · "),
            icon: icon(TextAlignLeft),
            perform: (signal) => openTextHit(hit, texts.foundFor, signal),
          }),
        ),
    [texts.found, texts.foundFor, titles],
  );

  return {
    items: useMemo(() => [...bookmarkItems, ...chatItems, ...textItems], [bookmarkItems, chatItems, textItems]),
    pending: bookmarks.pending || chats.pending || texts.pending,
    failure: bookmarks.failure ?? chats.failure ?? texts.failure,
  };
}
