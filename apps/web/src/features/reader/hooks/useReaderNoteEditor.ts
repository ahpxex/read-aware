import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { AppError } from "@read-aware/core";
import type { Note, Observed } from "@/features/annotations/lib/annotation-types";
import { createNote } from "@/features/annotations/lib/annotation-db";
import { changeObservedAnnotation } from "@/features/annotations/lib/native-annotation-mutations";
import type { ReaderAnnotationMarks } from "../lib/observe-reader-annotations";
import type { ActionTarget } from "../lib/reader-types";
import type { SelectionOverlayRect } from "@/features/selection";

/**
 * One draft at a time on the open passage: a new note (`base` null) or an edit
 * of one of its notes. An edit pins the note as observed when editing began —
 * observation updates never rebase it or discard the user's text, so a save
 * carries the original revision and a concurrent writer surfaces as a conflict.
 */
type Draft = { base: Observed<Note> | null; text: string };
type Card = { owner: number; bookId: string; target: ActionTarget; anchorRect: SelectionOverlayRect | null };

const emptyDraft: Draft = { base: null, text: "" };

/** Whether committing `draft` would write anything. */
function pending(draft: Draft): boolean {
  const text = draft.text.trim();
  if (!draft.base) return text.length > 0;
  // An emptied note is not a deletion — only Delete deletes — so it keeps its text.
  return text.length > 0 && draft.text !== draft.base.content;
}

/**
 * Write `draft` on the passage `card` holds: a new note, or an edit of the note
 * it began from. The book's `marks` have it at once, so it can be edited again
 * before the book's annotations are read anew.
 */
async function writeDraft(card: Card, draft: Draft, marks: ReaderAnnotationMarks | null): Promise<void> {
  if (draft.base) {
    const now = await changeObservedAnnotation(draft.base, { op: "updateNote", body: draft.text });
    if (now) marks?.changed(now);
    return;
  }
  const { cfiRange, chapterHref, text } = card.target;
  const note = await createNote(card.bookId, cfiRange, chapterHref, text, draft.text);
  marks?.created(note);
}

/**
 * The reader's note card for one passage: its notes, read in the caller's
 * live list, plus one draft. Closing saves ("close is save"): `done` commits
 * the draft and closes, so a dismissal — Escape, a tap on the page, turning
 * it, opening another passage — never loses what was written. A failed save
 * keeps the card open with the text, and reports. Leaving the book with the
 * card open (the reader closing, another book opening) is a dismissal too:
 * the draft is written and the card goes with the book; a failure then is
 * reported, as there is no card left to keep the text in.
 *
 * While the book is removed (`held`: another device removed it, and the
 * reader has not kept it), nothing can be saved: closing the card keeps it
 * open with its text, until the book is kept (then it saves as ever) or the
 * reader discards the draft. A card with nothing to save still closes.
 */
export function useReaderNoteEditor(
  bookId: string | undefined,
  clearSelection: () => void,
  report: (error: unknown, action: "save" | "delete") => void,
  marksRef: RefObject<ReaderAnnotationMarks | null>,
  held = false,
  /** A note of the passage was deleted, and the marks it was in. */
  removed?: (note: Observed<Note>, marks: ReaderAnnotationMarks | null) => void,
) {
  const [card, setCard] = useState<Card | null>(null);
  const [draft, setDraftState] = useState<Draft>(emptyDraft);
  const [isSaving, setIsSaving] = useState(false);
  const generation = useRef(0);
  const draftRef = useRef<Draft>(emptyDraft);
  const cardRef = useRef<Card | null>(null);
  /** The commit in flight for the current card, joined by any other caller. */
  const inFlight = useRef<{ owner: number; done: Promise<boolean> } | null>(null);
  const reportRef = useRef(report);
  reportRef.current = report;
  const heldRef = useRef(held);
  heldRef.current = held;
  const removedRef = useRef(removed);
  removedRef.current = removed;

  const setDraft = useCallback((next: Draft) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);
  const setOpenCard = useCallback((next: Card | null) => {
    cardRef.current = next;
    setCard(next);
  }, []);

  /**
   * The book is being left with the card open: close is save. A save already
   * in flight carries the card's text. Retires the card either way.
   */
  const leaveCard = useCallback(() => {
    const card = cardRef.current,
      draft = draftRef.current;
    const live = card !== null && card.owner === generation.current;
    if (live && inFlight.current?.owner !== card.owner && pending(draft)) {
      // The book went before the draft could be saved: say so rather than
      // let the text go quietly (a write would only be refused).
      if (heldRef.current)
        reportRef.current(
          new AppError("library/book-not-found", "The note's book was removed before it was saved"),
          "save",
        );
      else writeDraft(card, draft, marksRef.current).catch((error: unknown) => reportRef.current(error, "save"));
    }
    generation.current++;
  }, [marksRef]);

  useEffect(() => {
    generation.current++;
    inFlight.current = null;
    setOpenCard(null);
    setDraft(emptyDraft);
    setIsSaving(false);
    return leaveCard;
  }, [bookId, leaveCard, setDraft, setOpenCard]);

  /** Write the draft, if it holds anything. Resolves whether the card may move on. */
  const commit = useCallback((): Promise<boolean> => {
    const current = cardRef.current;
    if (!current || current.bookId !== bookId || current.owner !== generation.current) return Promise.resolve(false);
    if (inFlight.current?.owner === current.owner) return inFlight.current.done;
    const snapshot = draftRef.current;
    if (!pending(snapshot)) return Promise.resolve(true);
    // Held: the card stays, with the text, until the book is kept or the draft discarded.
    if (heldRef.current) return Promise.resolve(false);
    const owner = current.owner;
    setIsSaving(true);
    const done = (async () => {
      try {
        await writeDraft(current, snapshot, marksRef.current);
        // Written: the next draft on this card starts as a new note.
        if (generation.current === owner && draftRef.current === snapshot) setDraft(emptyDraft);
        return true;
      } catch (error) {
        // Keep the same draft and revision; a retry must not overwrite a newer writer.
        report(error, "save");
        return false;
      } finally {
        if (generation.current === owner) {
          inFlight.current = null;
          setIsSaving(false);
        }
      }
    })();
    inFlight.current = { owner, done };
    return done;
  }, [bookId, marksRef, report, setDraft]);

  const close = useCallback(() => {
    generation.current++;
    inFlight.current = null;
    setOpenCard(null);
    setDraft(emptyDraft);
    setIsSaving(false);
    clearSelection();
  }, [clearSelection, setDraft, setOpenCard]);

  /** Save the draft and close; on a failed save the card stays open with its text. */
  const done = useCallback(async (): Promise<void> => {
    const owner = cardRef.current?.owner;
    if (owner === undefined) return;
    const saved = await commit();
    if (saved && cardRef.current?.owner === owner) close();
  }, [close, commit]);

  /**
   * Open the card for a passage — at `anchorRect` — optionally editing one of
   * its notes. An open card is saved first; if that fails it stays open.
   */
  const open = useCallback(
    async (target: ActionTarget, anchorRect: SelectionOverlayRect | null, edit: Observed<Note> | null = null) => {
      if (!bookId || (edit && edit.bookId !== bookId)) return;
      if (cardRef.current && !(await commit())) return;
      generation.current++;
      inFlight.current = null;
      setIsSaving(false);
      setOpenCard({ owner: generation.current, bookId, target: structuredClone(target), anchorRect });
      setDraft(edit ? { base: structuredClone(edit), text: edit.content } : emptyDraft);
    },
    [bookId, commit, setDraft, setOpenCard],
  );

  /** Edit one of the passage's notes (or, with null, go back to a new one); the current draft is saved first. */
  const edit = useCallback(
    async (note: Observed<Note> | null) => {
      if (!cardRef.current || draftRef.current.base?.id === note?.id) return;
      if (!(await commit())) return;
      setDraft(note ? { base: structuredClone(note), text: note.content } : emptyDraft);
    },
    [commit, setDraft],
  );

  const setText = useCallback((text: string) => setDraft({ ...draftRef.current, text }), [setDraft]);

  /** Delete one of the passage's notes. Deleting the note being edited drops that edit. */
  const remove = useCallback(
    async (note: Observed<Note>) => {
      const owner = cardRef.current?.owner;
      const marks = marksRef.current;
      try {
        await changeObservedAnnotation(note, { op: "remove" });
        marks?.removed(note.id);
        removedRef.current?.(note, marks);
        if (cardRef.current?.owner === owner && draftRef.current.base?.id === note.id) setDraft(emptyDraft);
      } catch (error) {
        report(error, "delete");
      }
    },
    [marksRef, report, setDraft],
  );

  const current = card?.bookId === bookId ? card : null;
  return {
    open,
    done,
    close,
    edit,
    remove,
    setText,
    /** Commit the draft without closing (used before the card moves on). */
    commit,
    /** Let the draft go without saving it: the way out of a held card. */
    discard: close,
    draftKey: current?.owner ?? 0,
    isOpen: !!current,
    isSaving: !!current && isSaving,
    target: current?.target ?? null,
    anchorRect: current?.anchorRect ?? null,
    /** The note being edited, as it was when editing began; null for a new note. */
    editing: current ? draft.base : null,
    text: current ? draft.text : "",
    /** The card is open on a removed book: it says so, and closing it does not save. */
    held: !!current && held,
    /** The card holds text that only keeping the book can save. */
    holdsDraft: !!current && held && pending(draft),
  };
}
