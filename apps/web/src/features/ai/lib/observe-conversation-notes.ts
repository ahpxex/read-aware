import { AppError } from "@read-aware/core";
import { conversationCommands, type DeletedConversation } from "@/domain/conversation-control";
import { observeConversationInvalidation } from "@/domain/projection-invalidation";
import type { DomainActor } from "@/platform/domain-actor";
import { conversationNotes, type ConversationNote } from "./conversation-notes";
import {
  changeAnswerMark,
  loadAnswerMarks,
  loadBookConversations,
  markAnswer,
  restoreAnswerMark,
  unmarkAnswer,
  type AnswerMark,
  type AnswerMarkInput,
  type AnswerMarkRef,
} from "./conversation-store";

/**
 * Book conversations read as notes on their books (see
 * `conversation-notes.ts`), and the reader's marks on the
 * answers. Reads follow every change to the conversations — a turn saved, a
 * sync merge, an exchange deleted — and a failed read is reported as such,
 * never as no notes.
 */

export type ConversationNotesObservation =
  { status: "ready"; notes: ConversationNote[]; marks: AnswerMark[] } | { status: "failed"; error: unknown };

export type AnswerMarksObservation = { status: "ready"; marks: AnswerMark[] } | { status: "failed"; error: unknown };

const validBookId = (bookId: string) => typeof bookId === "string" && !!bookId.trim() && bookId.length <= 512;

/** One book's conversation notes (`bookId`), or every library book's (null), newest reads first to last. */
export function observeConversationNotes(
  bookId: string | null,
  handler: (event: ConversationNotesObservation) => unknown,
  lifetime?: AbortSignal,
): () => void {
  if (bookId !== null && !validBookId(bookId)) throw new AppError("ui/invalid-target", "A book ID is required");
  return observeConversationInvalidation(async () => {
    let event: ConversationNotesObservation;
    try {
      const read = await loadBookConversations(bookId ?? undefined);
      const notes = [...read.messages].flatMap(([id, messages]) => conversationNotes(id, messages));
      event = { status: "ready", notes, marks: read.marks };
    } catch (error) {
      event = { status: "failed", error };
    }
    if (!lifetime?.aborted) await handler(event);
  }, lifetime);
}

/** The reader's marks on one conversation's messages. */
export function observeAnswerMarks(
  conversationId: string,
  handler: (event: AnswerMarksObservation) => unknown,
  lifetime?: AbortSignal,
): () => void {
  if (!validBookId(conversationId)) throw new AppError("ui/invalid-target", "A conversation ID is required");
  return observeConversationInvalidation(async () => {
    let event: AnswerMarksObservation;
    try {
      event = { status: "ready", marks: await loadAnswerMarks(conversationId) };
    } catch (error) {
      event = { status: "failed", error };
    }
    if (!lifetime?.aborted) await handler(event);
  }, lifetime);
}

export function conversationNoteCommands(origin: DomainActor) {
  return {
    /** Delete exchanges of a book's notes: their messages leave the conversation. */
    removeMessages: (bookId: string, messageIds: readonly string[], signal?: AbortSignal) =>
      conversationCommands(origin).removeMessages({ kind: "book", id: bookId }, messageIds, signal),
    /** Undo such a delete. */
    restoreMessages: (deleted: DeletedConversation) => conversationCommands(origin).restore(deleted),
    mark: (input: AnswerMarkInput) => markAnswer(input, origin),
    changeMark: (mark: AnswerMarkRef & Pick<AnswerMark, "color" | "style">) => changeAnswerMark(mark, origin),
    unmark: (mark: AnswerMarkRef) => unmarkAnswer(mark, origin),
    /** Undo taking a mark off its answer. */
    restoreMark: (mark: AnswerMark) => restoreAnswerMark(mark, origin),
  };
}

export type { AnswerMark, AnswerMarkInput, ConversationNote };
