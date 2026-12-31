import type { AnswerMarkEntry, QuestionThread } from "@/features/annotations";
import { loadBookConversations, type AnswerMark } from "./conversation-store";
import { conversationNotes, exchangeAnswerText, noteMessageIds, type ConversationNote } from "./conversation-notes";
import { markdownPlainText } from "./markdown-plain-text";

/** A book's conversation note as the notes lists show it: summed up by its first question and answer. */
export function questionThread(note: ConversationNote): QuestionThread {
  const { place } = note;
  const text = place.kind === "passage" ? place.text : (place.quote ?? "");
  return {
    type: "question",
    id: `question:${note.bookId}:${note.key}`,
    bookId: note.bookId,
    placeKey: note.key,
    cfiRange: place.kind === "passage" ? place.cfiRange : null,
    chapterHref: place.kind === "unplaced" ? null : place.chapterHref,
    text,
    question: note.exchanges[0]!.question.content.trim(),
    answer: markdownPlainText(exchangeAnswerText(note.exchanges[0]!)),
    exchanges: note.exchanges.map((exchange) => ({
      question: exchange.question.content.trim(),
      answer: exchangeAnswerText(exchange),
    })),
    count: note.exchanges.length,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    messageIds: noteMessageIds(note.exchanges),
    searchText: [
      text,
      ...note.exchanges.flatMap((exchange) => [
        exchange.question.content,
        markdownPlainText(exchangeAnswerText(exchange)),
      ]),
    ].join("\n"),
  };
}

/** The questions asked about one book, by the place they were asked on. */
export async function bookQuestionThreads(bookId: string): Promise<QuestionThread[]> {
  const { messages } = await loadBookConversations(bookId);
  return conversationNotes(bookId, messages.get(bookId) ?? []).map(questionThread);
}

/** The books the reader has asked something about. */
export async function booksWithQuestions(): Promise<string[]> {
  const { messages } = await loadBookConversations();
  return [...messages].filter(([id, list]) => conversationNotes(id, list).length > 0).map(([id]) => id);
}

/** The reader's marks on the answers in `notes`, as the notes lists show them. */
export function answerMarkEntries(notes: readonly ConversationNote[], marks: readonly AnswerMark[]): AnswerMarkEntry[] {
  const answers = new Map(
    notes.flatMap((note) => {
      const thread = questionThread(note);
      return note.exchanges.flatMap(({ question, answers: replies }) =>
        replies.map((reply) => [reply.id, { thread, question: question.content.trim() }] as const),
      );
    }),
  );
  return marks.flatMap((mark) => {
    const answer = answers.get(mark.messageId);
    if (!answer) return [];
    return [
      {
        type: "answer-mark" as const,
        id: mark.id,
        ...answer,
        messageId: mark.messageId,
        text: mark.quote.replace(/\s+/g, " ").trim(),
        color: mark.color,
        createdAt: mark.createdAt,
      },
    ];
  });
}
