/**
 * The annotation import's flow (docs/features/annotation-import.md): pick the
 * files another reading app keeps, read them, let the user confirm which
 * library book each of their books is, then import book by book. The
 * reading, matching and placing are `lib/import`; this owns the steps and
 * what the dialog shows of them.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { errorCode } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import { captureAnnotationSource } from "@/domain/annotation-source";
import { isTauri } from "@/platform/environment";
import { createLogger } from "@/platform/logger";
import { nativeResourceFiles } from "@/platform/resource-files";
import { resourceAdapter } from "@/services/resources";
import { BookSourceMissingError, locateBookQuotes, type LibraryBook } from "@/features/library";
import { commitImportedAnnotations, listAnnotations } from "../lib/annotation-db";
import { importBookAnnotations, type ImportDeps } from "../lib/import/annotation-import";
import { matchShelfBook } from "../lib/import/book-matching";
import {
  addSkips,
  noSkips,
  type ImportedBook,
  type ImportedSource,
  type ImportSkips,
} from "../lib/import/imported-annotations";
import { readAnnotationSource } from "../lib/import/read-annotation-source";

const log = createLogger("annotation-import");

export const ANNOTATION_SOURCE_EXTENSIONS = ["txt", "lua", "sqlite"];

/** One book found in the picked files, and the library book it goes into (null: not imported). */
export type ImportRow = {
  key: string;
  title: string;
  authors: string[];
  count: number;
  bookId: string | null;
};

/** One book of the import with what came of it: `key` is its review row's, since titles repeat across files. */
export type ImportReportEntry = { key: string; title: string; code: string };

export type ImportReport = {
  placed: number;
  unplaced: number;
  duplicates: number;
  /** Books whose text could not be read, so nothing of theirs was placed. */
  textUnavailable: ImportReportEntry[];
  /** Books whose import stopped on a failure. */
  failed: ImportReportEntry[];
};

export type AnnotationImportState =
  | { step: "closed" }
  | { step: "choose" }
  | { step: "reading" }
  | { step: "review"; rows: ImportRow[]; skipped: ImportSkips }
  | { step: "importing"; done: number; total: number }
  | { step: "done"; report: ImportReport; skipped: ImportSkips };

/** Where the flow picks, reads and writes: the native app's, or a test's. */
export type AnnotationImportServices = {
  pick(signal: AbortSignal): Promise<Array<{ id: string; size: number }>>;
  read(file: { id: string; size: number }): Promise<ImportedSource>;
  release(id: string): Promise<void>;
  deps: ImportDeps;
};

const nativeServices: AnnotationImportServices = {
  pick: (signal) => resourceAdapter.pick({ multiple: true, extensions: ANNOTATION_SOURCE_EXTENSIONS }, signal),
  read: (file) =>
    readAnnotationSource({
      ...file,
      read: (offset, length) => nativeResourceFiles.read(file.id, offset, length),
    }),
  release: (id) => nativeResourceFiles.release(id),
  deps: {
    locate: locateBookQuotes,
    existing: (bookId) => listAnnotations({ bookId }),
    captureSource: captureAnnotationSource,
    commit: commitImportedAnnotations,
    // The book has no text here: its file is not on this device, or its content provider is gone.
    isTextUnavailable: (error) =>
      error instanceof BookSourceMissingError || errorCode(error) === "library/content-unavailable",
    warn: (message, error) => log.warn(message, error),
  },
};

export function useAnnotationImport(
  library: readonly LibraryBook[],
  services: AnnotationImportServices = nativeServices,
) {
  const { t } = useTranslation("reader");
  const { toast } = useToast();
  const [state, setState] = useState<AnnotationImportState>({ step: "closed" });
  const books = useRef(new Map<string, ImportedBook>());
  const skipped = useRef(noSkips());
  const running = useRef<AbortController | null>(null);

  const open = useCallback(() => setState({ step: "choose" }), []);

  const close = useCallback(() => {
    // Closing while importing stops it; what was committed stays.
    if (state.step === "importing") toast({ description: t("marks.import.stopped") });
    running.current?.abort();
    running.current = null;
    books.current = new Map();
    setState({ step: "closed" });
  }, [state.step, t, toast]);

  const choose = useCallback(async () => {
    const controller = new AbortController();
    running.current = controller;
    let picked: Array<{ id: string; size: number }> = [];
    try {
      picked = await services.pick(controller.signal);
      if (!picked.length || controller.signal.aborted) return;
      setState({ step: "reading" });
      const found = new Map<string, ImportedBook>();
      const skips = noSkips();
      for (const file of picked) {
        const source = await services.read(file);
        addSkips(skips, source.skipped);
        for (const [index, book] of source.books.entries()) found.set(`${file.id}:${index}`, book);
      }
      // Closed while reading: nothing to show.
      if (controller.signal.aborted) return;
      books.current = found;
      skipped.current = skips;
      const shelf = library.map((book) => ({ id: book.id, title: book.title, author: book.author }));
      setState({
        step: "review",
        skipped: skips,
        rows: [...found.entries()].map(([key, book]) => ({
          key,
          title: book.title,
          authors: book.authors,
          count: book.annotations.length,
          bookId: matchShelfBook(book, shelf),
        })),
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      log.warn("reading an annotation export failed", error);
      toast({ variant: "destructive", title: t("marks.import.readFailed"), description: describeError(error).body });
      setState({ step: "choose" });
    } finally {
      for (const file of picked)
        services.release(file.id).catch((error: unknown) => log.warn("releasing a picked file failed", error));
      if (running.current === controller) running.current = null;
    }
  }, [library, services, t, toast]);

  const setTarget = useCallback((key: string, bookId: string | null) => {
    setState((current) =>
      current.step === "review"
        ? { ...current, rows: current.rows.map((row) => (row.key === key ? { ...row, bookId } : row)) }
        : current,
    );
  }, []);

  const start = useCallback(async () => {
    if (state.step !== "review") return;
    const work = state.rows.flatMap((row) => {
      const book = books.current.get(row.key);
      return row.bookId && book ? [{ row, bookId: row.bookId, book }] : [];
    });
    const total = work.reduce((sum, item) => sum + item.book.annotations.length, 0);
    const controller = new AbortController();
    running.current = controller;
    const report: ImportReport = { placed: 0, unplaced: 0, duplicates: 0, textUnavailable: [], failed: [] };
    let done = 0;
    // A commit already dispatched when the dialog closed still resolves:
    // nothing may reopen the dialog after that.
    const show = (next: AnnotationImportState) => {
      if (!controller.signal.aborted) setState(next);
    };
    show({ step: "importing", done, total });
    for (const { row, bookId, book } of work) {
      try {
        const outcome = await importBookAnnotations(bookId, book, services.deps, "user", controller.signal, (count) => {
          done += count;
          show({ step: "importing", done, total });
        });
        report.placed += outcome.placed;
        report.unplaced += outcome.unplaced;
        report.duplicates += outcome.duplicates;
        done += outcome.duplicates;
        if (outcome.textUnavailable)
          report.textUnavailable.push({ key: row.key, title: row.title, code: outcome.textUnavailable });
        if (outcome.failed) report.failed.push({ key: row.key, title: row.title, code: outcome.failed });
      } catch (error) {
        // Closing the dialog stopped the import; it said so then.
        if (controller.signal.aborted) return;
        log.error("annotation import failed for a book", error);
        report.failed.push({ key: row.key, title: row.title, code: errorCode(error) ?? "internal" });
      }
      if (controller.signal.aborted) return;
      show({ step: "importing", done, total });
    }
    if (running.current === controller) running.current = null;
    books.current = new Map();
    show({ step: "done", report, skipped: skipped.current });
  }, [services, state]);

  const shelfOptions = useMemo(
    () => library.map((book) => ({ value: book.id, label: book.title, description: book.author ?? undefined })),
    [library],
  );

  return { state, available: isTauri(), open, close, choose, setTarget, start, shelfOptions };
}
