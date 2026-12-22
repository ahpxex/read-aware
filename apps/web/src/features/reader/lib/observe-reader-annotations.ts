import type { RefObject } from "react";
import { observeBookAnnotations } from "@/domain/annotations";
import type { Annotation, Highlight, Note } from "@/features/annotations/lib/annotation-types";
import { observeConversationNotes, type AnswerMark, type ConversationNote } from "@/features/ai";
import { createLogger } from "@/platform/logger";
import type { FoliateView } from "./foliate-engine";
import { reconcileAnnotationMarks, type AskedPassage, type ReaderMarkItem } from "./highlight-renderer";

const log = createLogger("reader-annotations");

export type ReaderAnnotationMarks = {
  dispose(): void;
  /** Show a row the store returned for this reader's own write without waiting
   *  for the observer to re-read the whole book. The observer stays the
   *  authority: its next snapshot finds the mark already drawn, or removes it. */
  adopt(annotation: Annotation): void;
};

/** The book's questions, as the reader shows them: the notes they make, and the marks on their answers. */
export type ReaderConversationNotes = { notes: ConversationNote[]; marks: AnswerMark[] };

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
 * annotations, an adopted stored row, or a reading of its questions replaces
 * the session's lists and repaints only what changed. Repaints run one after
 * another, each from what the last one drew, so two sources changing at once
 * never leave a mark the newer state does not have.
 */
export function createReaderAnnotationMarks(
  bookId: string,
  view: Pick<FoliateView, "addAnnotation" | "deleteAnnotation">,
  highlights: RefObject<Highlight[]>,
  notes: RefObject<Note[]>,
  changed: (highlights: Highlight[], notes: Note[]) => void,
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
  const show = (items: Annotation[]) => {
    highlights.current = items.filter((item): item is Highlight => item.type === "highlight");
    notes.current = items.filter((item): item is Note => item.type === "note");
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
    adopt: (annotation: Annotation) => {
      if (lifetime.signal.aborted || annotation.bookId !== bookId) return Promise.resolve();
      if (annotation.type !== "highlight" && annotation.type !== "note") return Promise.resolve();
      const current = [...highlights.current, ...notes.current];
      return show([annotation, ...current.filter((item) => item.id !== annotation.id)]);
    },
    lifetime,
  };
}

export function observeReaderAnnotations(
  bookId: string,
  view: FoliateView,
  highlights: RefObject<Highlight[]>,
  notes: RefObject<Note[]>,
  changed: (highlights: Highlight[], notes: Note[]) => void,
  asked: RefObject<AskedPassage[]>,
  questionsChanged: (questions: ReaderConversationNotes) => void,
): ReaderAnnotationMarks {
  const marks = createReaderAnnotationMarks(bookId, view, highlights, notes, changed, asked);
  const stop = observeBookAnnotations(
    bookId,
    (event) => marks.show(event.status === "ready" ? event.result : []),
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
      questionsChanged({ notes: event.notes, marks: event.marks });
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
    adopt: (annotation) => {
      void marks.adopt(annotation);
    },
  };
}
