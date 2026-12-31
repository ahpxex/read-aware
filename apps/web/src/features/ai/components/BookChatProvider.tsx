import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useAnswerMarks, type AnswerMarks } from "../hooks/useAnswerMarks";
import { useBookConversation, type BookConversation } from "../hooks/useBookConversation";
import type { ChatReadingCursor } from "../lib/chat-types";

/** The open book's conversation, as every surface that shows some of it has it. */
export type BookChat = {
  book: { id: string; title: string };
  conversation: BookConversation;
  /** The reader's marks on the replies. */
  marks: AnswerMarks;
  /** Something in the conversation took the reader to a place in the book: what covers the page steps aside. */
  onShowPage?: () => void;
};

const BookChatContext = createContext<BookChat | null>(null);

/**
 * The conversation about the open book, held once for the reader. The chat
 * panel shows it whole; a passage's note card and the notes panel show the
 * part asked at one place. All of them read the same messages, the same reply
 * while it streams and the same marks, and any of them can send, so what is
 * said in one is in the others at once.
 *
 * While not `active` there is no chat (`useBookChat` is null) and nothing is
 * read: a book is on screen before its conversation is wanted.
 */
export function BookChatProvider({
  bookId,
  bookTitle,
  readingCursor = null,
  active = true,
  onShowPage,
  children,
}: {
  bookId: string;
  bookTitle: string;
  /** Live viewport snapshot, sampled again when a question is sent. */
  readingCursor?: ChatReadingCursor | null;
  active?: boolean;
  onShowPage?: () => void;
  children: ReactNode;
}) {
  const conversation = useBookConversation(bookId, bookTitle, "book", readingCursor, active);
  const marks = useAnswerMarks(active ? bookId : null);
  const book = useMemo(() => ({ id: bookId, title: bookTitle }), [bookId, bookTitle]);
  return (
    <BookChatContext value={active ? { book, conversation, marks, onShowPage } : null}>{children}</BookChatContext>
  );
}

/** The open book's conversation; null where no book's chat is at hand. */
export function useBookChat(): BookChat | null {
  return useContext(BookChatContext);
}
