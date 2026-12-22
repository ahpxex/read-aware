import type { ChatMessage, ChatSelectionAttachment } from "./chat-types";
import { passageOf, quoteOf } from "./message-attachments";

/**
 * A book conversation read as notes on the book. A question and the answer to
 * it are the reader's input on the book as much as a note is, so each
 * belongs where it was asked: on the passage it carries, or — asked with no
 * passage — on the chapter the reader was in. One that answers to words of a
 * reply goes on where that reply is. The questions on one place,
 * with their answers, are one note: a thread, oldest first.
 *
 * The conversation stays one transcript (the chat shows it whole); this is a
 * pure reading of it, so a note is never stored apart from its messages and
 * cannot disagree with the chat.
 */

/** Where a question belongs. */
export type QuestionPlace =
  /** The passage it carries (its selection attachment's anchor). */
  | { kind: "passage"; cfiRange: string; text: string; chapterHref: string | null }
  /** The chapter the reader was in, for a question with no anchored passage. */
  | { kind: "chapter"; chapterHref: string; quote: string | null }
  /** Neither: a question saved before questions recorded their chapter. */
  | { kind: "unplaced"; quote: string | null };

/** A question and the replies that followed it, up to the next question. */
export interface ConversationExchange {
  question: ChatMessage;
  answers: ChatMessage[];
}

/** The questions asked on one place, with their answers: one note. */
export interface ConversationNote {
  /** Stable while the place is: `passage:<cfi>`, `chapter:<href>` or `unplaced`. */
  key: string;
  bookId: string;
  place: QuestionPlace;
  /** Oldest first. */
  exchanges: ConversationExchange[];
  /** When its first question was asked. */
  createdAt: string;
  /** When its last message was written. */
  updatedAt: string;
}

/**
 * Where a question was asked, by what it carries itself: its passage, or the
 * chapter on screen. One that only quotes a reply belongs where that reply
 * does (`conversationNotes`).
 */
export function questionPlace(question: ChatMessage): QuestionPlace {
  const passage = passageOf(question);
  if (passage?.cfiRange)
    return {
      kind: "passage",
      cfiRange: passage.cfiRange,
      text: passage.text,
      chapterHref: passage.chapterHref ?? question.chapterHref ?? null,
    };
  // A passage the reader could not anchor (a format without range locators)
  // still quotes its words; the note sits on its chapter.
  const quote = passage?.text || null;
  const chapterHref = passage?.chapterHref ?? question.chapterHref;
  return chapterHref ? { kind: "chapter", chapterHref, quote } : { kind: "unplaced", quote };
}

/** The key of the note on a passage. */
export const passageNoteKey = (cfiRange: string) => `passage:${cfiRange}`;

export function placeKey(place: QuestionPlace): string {
  return place.kind === "passage"
    ? passageNoteKey(place.cfiRange)
    : place.kind === "chapter"
      ? `chapter:${place.chapterHref}`
      : "unplaced";
}

/** The conversation's exchanges, in transcript order. Replies before any question belong to none. */
export function conversationExchanges(messages: readonly ChatMessage[]): ConversationExchange[] {
  const exchanges: ConversationExchange[] = [];
  for (const message of messages) {
    if (message.role === "user") exchanges.push({ question: message, answers: [] });
    else exchanges.at(-1)?.answers.push(message);
  }
  return exchanges;
}

/** A book conversation's notes, by the time each was first asked (oldest first). */
export function conversationNotes(bookId: string, messages: readonly ChatMessage[]): ConversationNote[] {
  const notes = new Map<string, ConversationNote>();
  /** Where each message so far belongs: a question quoting one goes on there. */
  const placeOf = new Map<string, QuestionPlace>();
  for (const exchange of conversationExchanges(messages)) {
    const quoted = quoteOf(exchange.question);
    const place =
      (!passageOf(exchange.question) && quoted && placeOf.get(quoted.messageId)) || questionPlace(exchange.question);
    for (const message of [exchange.question, ...exchange.answers]) placeOf.set(message.id, place);
    const key = placeKey(place);
    const last = exchange.answers.at(-1) ?? exchange.question;
    const note = notes.get(key);
    if (!note) {
      notes.set(key, {
        key,
        bookId,
        place,
        exchanges: [exchange],
        createdAt: exchange.question.createdAt,
        updatedAt: last.createdAt,
      });
      continue;
    }
    note.exchanges.push(exchange);
    if (last.createdAt > note.updatedAt) note.updatedAt = last.createdAt;
    // A later question on the same chapter may be the one quoting a passage.
    if (note.place.kind !== "passage" && !note.place.quote && "quote" in place && place.quote)
      note.place = { ...note.place, quote: place.quote };
  }
  return [...notes.values()];
}

/**
 * The passage the reply `messageId` is about: its question's, or, when that
 * question only quoted an earlier reply, that one's. Quoting the reply asks
 * about the same passage again.
 */
export function replyPassage(messages: readonly ChatMessage[], messageId: string): ChatSelectionAttachment | null {
  const passages = new Map<string, ChatSelectionAttachment | null>();
  for (const { question, answers } of conversationExchanges(messages)) {
    const passage = passageOf(question) ?? passages.get(quoteOf(question)?.messageId ?? "") ?? null;
    for (const answer of answers) passages.set(answer.id, passage);
  }
  return passages.get(messageId) ?? null;
}

/** Every message of a note's exchanges: what deleting the note removes. */
export function noteMessageIds(exchanges: readonly ConversationExchange[]): string[] {
  return exchanges.flatMap((exchange) => [exchange.question.id, ...exchange.answers.map((answer) => answer.id)]);
}

/** The reply text an exchange shows: its saved answers' prose, in order. */
export function exchangeAnswerText(exchange: ConversationExchange): string {
  return exchange.answers
    .map((answer) => answer.content.trim())
    .filter(Boolean)
    .join("\n\n");
}
