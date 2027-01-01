import { getDefaultStore } from "jotai";
import { userDomain } from "@/domain";
import { readerPanels } from "@/services/reader-panels";
import { workspace } from "@/services/workspace";
import { foundMessageAtom } from "../state/found-message";
import { isGlobalThreadId } from "./conversation-store";

/** Opens a conversation at one of its messages: a thread on the Agent page, a book's own beside the open book. */
export async function openConversationAt(
  conversationId: string,
  messageId: string,
  signal?: AbortSignal,
): Promise<void> {
  if (isGlobalThreadId(conversationId)) {
    await userDomain.conversations.commands.selectThread(conversationId, signal);
    getDefaultStore().set(foundMessageAtom, messageId);
    await workspace.navigate({ surface: "agent" }, undefined, signal, true);
    return;
  }
  await userDomain.reading.commands.openBook(conversationId, signal);
  // The book was closed again, or another opened: there is nothing to open it beside.
  if (!(await readerPanels.whenAttached(conversationId, signal))) return;
  getDefaultStore().set(foundMessageAtom, messageId);
  await readerPanels.setPanel("chat", true, signal, { bookId: conversationId });
}
