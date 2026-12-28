import type { ConversationTarget } from "@read-aware/core";

/**
 * The column a conversation is set in: the messages, the composer under them
 * and what stands between the two keep one measure and one margin, so that
 * their words start at the same edge. The reader's panel has a panel's margin;
 * the Agent page has the margin of the app's other pages, its title's.
 */
type ChatSurface = ConversationTarget["kind"];

const GUTTER: Record<ChatSurface, string> = { book: "px-4", global: "px-6" };

export function chatColumnClassName(surface: ChatSurface): string {
  return `mx-auto w-full max-w-2xl ${GUTTER[surface]}`;
}
