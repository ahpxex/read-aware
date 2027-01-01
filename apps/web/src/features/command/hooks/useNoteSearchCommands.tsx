import { useMemo } from "react";
import { Highlighter, NotePencil } from "@phosphor-icons/react";
import type { AnnotationItem } from "@read-aware/core";
import { userDomain } from "@/domain";
import type { ErrorDescription } from "@/i18n";
import type { LibraryBook } from "@/features/library";
import { createLogger } from "@/platform/logger";
import type { CommandItem } from "../lib/build-commands";
import { foundSnippet } from "../lib/found-snippet";
import { useSettledSearch } from "./useSettledSearch";

const log = createLogger("command-notes");

/** Of each kind; the notes page lists them all. */
const LIMIT = 10;

/** The questions asked about a book are searched on their own page, not here. */
async function searchNotes(query: string): Promise<AnnotationItem[]> {
  const pages = await Promise.all(
    (["highlight", "note"] as const).map((kind) => userDomain.annotations.queries.page({ kind, query, limit: LIMIT })),
  );
  return pages.flatMap((page) => page.items).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
const reportFailure = (error: unknown) => log.warn("searching the highlights and notes failed", error);

/**
 * The reader's highlights and notes matching the search, each opening the book
 * at its passage; newest first.
 */
export function useNoteSearchCommands(
  active: boolean,
  query: string,
  books: LibraryBook[],
): { items: CommandItem[]; pending: boolean; failure: ErrorDescription | null } {
  const { found, foundFor, pending, failure } = useSettledSearch(
    active ? query.trim() : "",
    searchNotes,
    reportFailure,
  );

  const items = useMemo(() => {
    const titles = new Map(books.map((book) => [book.id, book.title]));
    return (found ?? []).flatMap((mark): CommandItem[] => {
      const bookTitle = titles.get(mark.bookId);
      // Its book has left the library: there is nothing to open.
      if (bookTitle === undefined) return [];
      const body = mark.kind === "note" ? mark.body || mark.quotedText || "" : mark.text;
      const Glyph = mark.kind === "note" ? NotePencil : Highlighter;
      const { bookId, anchor: cfi } = mark;
      return [
        {
          id: `note-${mark.id}`,
          kind: "found",
          group: "notes",
          title: foundSnippet(body, foundFor),
          subtitle: bookTitle,
          icon: <Glyph size={16} weight="regular" aria-hidden="true" />,
          ...(cfi
            ? { perform: () => userDomain.reading.commands.goTo({ bookId, cfi }) }
            : { hostCommand: { id: "open-book" as const, args: { bookId } } }),
        },
      ];
    });
  }, [found, foundFor, books]);
  return { items, pending, failure };
}
