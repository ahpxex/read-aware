import type { RefObject } from "react";
import { observeBookAnnotations } from "@/domain/annotations";
import type { Highlight, Note, Observed } from "@/features/annotations/lib/annotation-types";
import { observeConversationNotes, type ConversationNote } from "@/features/ai";
import { createLogger } from "@/platform/logger";
import type { FoliateView } from "./foliate-engine";
import { reconcileAnnotationMarks, type AskedPassage, type ReaderMarkItem } from "./highlight-renderer";

const log = createLogger("reader-annotations");

/**
 * The marks and notes one reader session shows, and what its reader just did to
 * them. A write is shown as soon as the store has taken it, without waiting for
 * the observer to read the whole book again, and the next change starts from
 * it. The observer stays the authority: its next snapshot finds the same rows,
 * or corrects them.
 */
export type ReaderAnnotationMarks = {
  dispose(): void;
  /** A row the reader made. One the observer has listed meanwhile stays as listed. */
  created(annotation: Observed): void;
  /** A row the reader changed, as the store now holds it. */
  changed(annotation: Observed): void;
  removed(id: string): void;
  /** The mark as it stands, if it still exists. */
  highlight(id: string): Observed<Highlight> | null;
  /** The mark on exactly this passage, as the page draws it: the first on its range. */
  highlightOn(cfiRange: string): Observed<Highlight> | null;
};

/** The first mark on a passage is the one the page draws, and the one its controls act on. */
export function markOn(marks: readonly Observed<Highlight>[], cfiRange: string): Observed<Highlight> | null {
  return marks.find((mark) => mark.cfiRange === cfiRange) ?? null;
}

/** The passages a book's questions were asked about, as the page draws them. */
export function askedPassages(notes: readonly ConversationNote[]): AskedPassage[] {
  return notes.flatMap((note) =>
    note.place.kind === "passage"
      ? [
          {
            type: "asked" as const,
            id: note.key,
            cfiRange: note.place.cfiRange,
            text: note.place.text,
            chapterHref: note.place.chapterHref,
          },
        ]
      : [],
  );
}

/**
 * The marks one reader session shows for a book: each snapshot of its
 * annotations, a write of the reader's own, or a reading of its questions replaces
 * the session's lists and repaints only what changed. Repaints run one after
 * another, each from what the last one drew, so two sources changing at once
 * never leave a mark the newer state does not have.
 */
export function createReaderAnnotationMarks(
  bookId: string,
  view: Pick<FoliateView, "addAnnotation" | "deleteAnnotation">,
  highlights: RefObject<Observed<Highlight>[]>,
  notes: RefObject<Observed<Note>[]>,
  changed: (highlights: Observed<Highlight>[], notes: Observed<Note>[]) => void,
  asked: RefObject<AskedPassage[]> = { current: [] },
) {
  const lifetime = new AbortController();
  let drawn: ReaderMarkItem[] = [];
  let painting: Promise<void> = Promise.resolve();
  const repaint = () => {
    // Each mark's failure is reported where it happens; a repaint never rejects, so the chain never stalls.
    painting = painting.then(() => {
      if (lifetime.signal.aborted) return;
      const previous = drawn;
      drawn = [...highlights.current, ...notes.current, ...asked.current];
      return reconcileAnnotationMarks(view, previous, drawn, lifetime.signal, (error) =>
        log.warn("Could not reconcile stored annotation marker", error),
      );
    });
    return painting;
  };
  // The session's own copy: a change still on its way when the book is left
  // finds the rows it began with, not the next book's.
  let rows: readonly Observed[] = [];
  const isHighlight = (item: Observed): item is Observed<Highlight> => item.type === "highlight";
  const show = (items: readonly Observed[]) => {
    rows = items;
    if (lifetime.signal.aborted) return Promise.resolve();
    highlights.current = items.filter(isHighlight);
    notes.current = items.filter((item): item is Observed<Note> => item.type === "note");
    changed(highlights.current, notes.current);
    return repaint();
  };
  return {
    show,
    /** The passages questions were asked about, read again. */
    showAsked: (passages: AskedPassage[]) => {
      asked.current = passages;
      return repaint();
    },
    created: (annotation: Observed) =>
      annotation.bookId !== bookId || rows.some(({ id }) => id === annotation.id)
        ? Promise.resolve()
        : show([annotation, ...rows]),
    changed: (annotation: Observed) => show(rows.map((row) => (row.id === annotation.id ? annotation : row))),
    removed: (id: string) => show(rows.filter((row) => row.id !== id)),
    highlight: (id: string) => rows.filter(isHighlight).find((row) => row.id === id) ?? null,
    highlightOn: (cfiRange: string) => markOn(rows.filter(isHighlight), cfiRange),
    lifetime,
  };
}

export function observeReaderAnnotations(
  bookId: string,
  view: FoliateView,
  highlights: RefObject<Observed<Highlight>[]>,
  notes: RefObject<Observed<Note>[]>,
  changed: (highlights: Observed<Highlight>[], notes: Observed<Note>[]) => void,
  asked: RefObject<AskedPassage[]>,
): ReaderAnnotationMarks {
  const marks = createReaderAnnotationMarks(bookId, view, highlights, notes, changed, asked);
  const stop = observeBookAnnotations(
    bookId,
    // A failed read is logged and tried again; the page keeps what it shows meanwhile.
    (event) => (event.status === "ready" ? marks.show(event.result) : undefined),
    marks.lifetime.signal,
  );
  // A failed read keeps what the page shows: the questions are still there,
  // and the next change to the conversation reads them again.
  const stopQuestions = observeConversationNotes(
    bookId,
    (event) => {
      if (event.status === "failed") {
        log.warn("Could not read the book's questions", event.error);
        return;
      }
      return marks.showAsked(askedPassages(event.notes));
    },
    marks.lifetime.signal,
  );
  return {
    dispose: () => {
      marks.lifetime.abort();
      stop();
      stopQuestions();
    },
    created: (annotation) => void marks.created(annotation),
    changed: (annotation) => void marks.changed(annotation),
    removed: (id) => void marks.removed(id),
    highlight: marks.highlight,
    highlightOn: marks.highlightOn,
  };
}
