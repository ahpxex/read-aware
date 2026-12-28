import type { ComponentProps } from "react";
import { BookChatProvider } from "@/features/ai/components/BookChatProvider";
import { ChatPanel } from "@/features/ai/components/ChatPanel";

/** The chat panel of one open book: the conversation the reader holds, with the panel in it. */
export function BookChatPanel({
  bookId,
  bookTitle,
  ...panel
}: Pick<ComponentProps<typeof BookChatProvider>, "bookId" | "bookTitle"> & ComponentProps<typeof ChatPanel>) {
  return (
    <BookChatProvider bookId={bookId} bookTitle={bookTitle}>
      <ChatPanel {...panel} />
    </BookChatProvider>
  );
}
