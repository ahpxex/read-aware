/**
 * The notes page's export: what the page lists, by its book, kind and search,
 * saved as one Markdown file where the reader says.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@read-aware/ui";
import { userDomain } from "@/domain";
import type { LibraryBook } from "@/features/library";
import { chapterAnchorsFromToc, filterMarks, type ChapterAnchor, type MarksFilter } from "@/features/reader/runtime";
import { describeError, describeErrorCode, useTranslation, type ErrorDescription } from "@/i18n";
import { exportTextFile } from "@/platform/export-file";
import { createLogger } from "@/platform/logger";
import type { BookMarks } from "../lib/marks-by-book";
import { notesDocument, notesFilename, type NotesDocumentBook } from "../lib/notes-document";

const log = createLogger("annotation-export");

/** Books whose contents are read at once: each read may open the book's file. */
const READERS = 4;
/** A preparation longer than this says that it is under way. */
const SAY_AFTER_MS = 800;

export type AnnotationsExportScope = {
  books: readonly BookMarks<LibraryBook>[];
  selectedBookId: string | null;
  filter: MarksFilter;
  query: string;
  /** The highlights and notes could not be read. */
  loadFailed: boolean;
  loadErrorCode?: string;
  /** The questions could not be read. */
  questionsFailure: ErrorDescription | null;
};

export function useAnnotationsExport(scope: AnnotationsExportScope) {
  const { t } = useTranslation("reader");
  const { toast } = useToast();
  const [exporting, setExporting] = useState(false);
  const running = useRef<AbortController | null>(null);
  // The page is left: nothing opens a save panel over the next one.
  useEffect(() => () => running.current?.abort(), []);

  const { books, selectedBookId, filter, query, loadFailed, loadErrorCode, questionsFailure } = scope;
  const exportNotes = useCallback(async () => {
    if (running.current) return;
    // A file without what could not be read would look complete.
    const unread = loadFailed ? describeErrorCode(loadErrorCode ?? "annotations/observation-failed") : questionsFailure;
    if (unread) {
      toast({ variant: "destructive", title: t("marks.export.failed"), description: unread.body });
      return;
    }
    const listed = books
      .filter(({ bookId }) => selectedBookId === null || bookId === selectedBookId)
      .map((entry) => ({ ...entry, marks: filterMarks(entry.marks, filter, query) }))
      .filter(({ marks }) => marks.length > 0);
    if (listed.length === 0) {
      toast({ description: t("marks.export.nothing") });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    running.current = controller;
    setExporting(true);
    const slow = setTimeout(() => toast({ description: t("marks.export.preparing") }), SAY_AFTER_MS);
    try {
      const chapters = await readChapters(listed, signal);
      clearTimeout(slow);
      const document = listed.map(
        ({ bookId, book, marks }): NotesDocumentBook => ({
          title: book?.title ?? t("marks.removedBook"),
          author: book?.author,
          chapters: chapters.get(bookId) ?? [],
          marks,
        }),
      );
      const only = selectedBookId === null ? null : document[0]!.title;
      const saved = await exportTextFile(
        {
          filename: notesFilename(only ? t("marks.export.bookFile", { title: only }) : t("marks.export.allFile")),
          content: notesDocument(document, {
            question: (text) => t("marks.export.question", { text }),
            answer: t("marks.export.answer"),
          }),
          mimeType: "text/markdown;charset=utf-8",
        },
        signal,
      );
      if (saved) toast({ variant: "success", description: t("marks.export.done") });
    } catch (error) {
      if (signal.aborted) return;
      log.error("exporting the notes failed", error);
      toast({ variant: "destructive", title: t("marks.export.failed"), description: describeError(error).body });
    } finally {
      clearTimeout(slow);
      running.current = null;
      setExporting(false);
    }
  }, [books, selectedBookId, filter, query, loadFailed, loadErrorCode, questionsFailure, t, toast]);

  return { exportNotes, exporting };
}

/**
 * The listed books' chapters, by book. One whose contents cannot be read (its
 * file is not on this device, or it left the library) is written without
 * chapter headings, as the page lists it.
 */
async function readChapters(
  listed: readonly BookMarks<LibraryBook>[],
  signal: AbortSignal,
): Promise<Map<string, ChapterAnchor[]>> {
  const chapters = new Map<string, ChapterAnchor[]>();
  const waiting = listed.filter(({ book }) => book !== null).map(({ bookId }) => bookId);
  const reader = async () => {
    for (let bookId = waiting.shift(); bookId !== undefined; bookId = waiting.shift()) {
      try {
        const toc = await userDomain.library.queries.books.getNavigationToc(bookId, signal);
        chapters.set(bookId, chapterAnchorsFromToc(toc.entries));
      } catch (error) {
        signal.throwIfAborted();
        log.warn("reading the contents for a book's exported notes failed", error);
      }
    }
  };
  await Promise.all(Array.from({ length: READERS }, reader));
  return chapters;
}
