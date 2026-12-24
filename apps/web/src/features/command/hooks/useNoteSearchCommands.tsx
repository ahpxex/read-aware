import { useEffect, useMemo, useState } from "react";
import { Highlighter, NotePencil } from "@phosphor-icons/react";
import type { AnnotationItem } from "@read-aware/core";
import { userDomain } from "@/domain";
import { describeError, type ErrorDescription } from "@/i18n";
import type { LibraryBook } from "@/features/library";
import { createLogger } from "@/platform/logger";
import type { CommandItem } from "../lib/build-commands";
import { noteSnippet } from "../lib/note-snippet";

const log = createLogger("command-notes");

/** A pause in the typing before the store is asked. */
const SETTLE_MS = 150;
/** Of each kind; the notes page lists them all. */
const LIMIT = 10;

type Found = { query: string; marks: AnnotationItem[]; failure: ErrorDescription | null };

/**
 * The reader's highlights and notes matching the search, each opening the book
 * at its passage; newest first. While `pending`, the answer to the query before
 * this one stays, so the list under the typing does not come and go.
 */
export function useNoteSearchCommands(
  active: boolean,
  query: string,
  books: LibraryBook[],
): { items: CommandItem[]; pending: boolean; failure: ErrorDescription | null } {
  const asked = active ? query.trim() : "";
  const [found, setFound] = useState<Found | null>(null);
  useEffect(() => {
    if (!asked) {
      setFound(null);
      return;
    }
    let current = true;
    const search = async () => {
      // The questions asked about a book are searched on their own page, not here.
      const pages = await Promise.all(
        (["highlight", "note"] as const).map((kind) =>
          userDomain.annotations.queries.page({ kind, query: asked, limit: LIMIT }),
        ),
      );
      return pages.flatMap((page) => page.items).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    };
    const timer = window.setTimeout(() => {
      search().then(
        (marks) => {
          if (current) setFound({ query: asked, marks, failure: null });
        },
        (error: unknown) => {
          log.warn("searching the highlights and notes failed", error);
          if (current) setFound({ query: asked, marks: [], failure: describeError(error) });
        },
      );
    }, SETTLE_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [asked]);

  const items = useMemo(() => {
    const titles = new Map(books.map((book) => [book.id, book.title]));
    return (found?.marks ?? []).flatMap((mark): CommandItem[] => {
      const bookTitle = titles.get(mark.bookId);
      // Its book has left the library: there is nothing to open.
      if (bookTitle === undefined) return [];
      const body = mark.kind === "note" ? mark.body || mark.quotedText || "" : mark.text;
      const Glyph = mark.kind === "note" ? NotePencil : Highlighter;
      const { bookId, anchor: cfi } = mark;
      return [
        {
          id: `note-${mark.id}`,
          kind: "note",
          group: "notes",
          title: noteSnippet(body, found!.query),
          subtitle: bookTitle,
          icon: <Glyph size={16} weight="regular" aria-hidden="true" />,
          ...(cfi
            ? { perform: () => userDomain.reading.commands.goTo({ bookId, cfi }) }
            : { hostCommand: { id: "open-book" as const, args: { bookId } } }),
        },
      ];
    });
  }, [found, books]);
  return { items, pending: asked !== (found?.query ?? ""), failure: found?.failure ?? null };
}
