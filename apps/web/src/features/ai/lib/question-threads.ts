import type { QuestionThread } from "@/features/annotations";
import { exchangeAnswerText, noteMessageIds, type ConversationNote } from "./conversation-notes";
import { markdownPlainText } from "./markdown-plain-text";

/** A book's conversation note as the notes lists show it: summed up by its first question and answer. */
export function questionThread(note: ConversationNote): QuestionThread {
  const { place } = note;
  const text = place.kind === "passage" ? place.text : (place.quote ?? "");
  return {
    type: "question",
    id: `question:${note.bookId}:${note.key}`,
    bookId: note.bookId,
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
