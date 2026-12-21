import { useEffect, useRef, useState } from "react";
import { useAtomValue, useStore } from "jotai";
import { useBookConversation } from "../hooks/useBookConversation";
import type { ChatReadingCursor, ChatSelectionAttachment } from "../lib/chat-types";
import { askAiAdoptedIdAtom, askAiRequestAtom } from "../state/chat-intent";
import { ChatComposer, type ChatComposerHandle } from "./ChatComposer";
import { ChatTranscript } from "./ChatTranscript";
import { ChatTurnRequest } from "./ChatTurnRequest";
import { useConversationTurnRequests } from "../hooks/useConversationTurnRequests";
import { useReadingAiSurface } from "../hooks/useReadingAiSurface";
import { actorFromEvent, causalActor, type DomainActor } from "@/platform/domain-actor";

/**
 * The book's AI conversation, rendered as panel content (the note panel owns the
 * tab chrome). One persistent conversation per book; "Ask AI about this" feeds a
 * passage into the composer rather than opening a new thread.
 */
export function ChatPanel({
  bookId,
  bookTitle,
  focusRequestId = 0,
  focusOrigin,
  readingCursor = null,
  revealed = true,
}: {
  bookId: string;
  bookTitle: string;
  /**
   * Whether the host currently shows the panel. The conversation binding stays
   * live while hidden (agent and plugin turn requests target it), but the
   * transcript renders from the first reveal on: laying out a long Markdown
   * history behind a closed panel was a large share of opening a book.
   */
  revealed?: boolean;
  /**
   * Bumped by the host each time the reader *opens* this panel — that gesture,
   * and only that one, puts the caret in the composer. It is deliberately not a
   * "panel is visible" flag: the panel also comes back into view whenever the
   * dismissed reader chrome is revealed again, and focusing there would raise
   * the phone's soft keyboard over a page the reader only meant to look at.
   */
  focusRequestId?: number;
  focusOrigin?: DomainActor;
  /** Live viewport snapshot, sampled again by the conversation hook at send time. */
  readingCursor?: ChatReadingCursor | null;
}) {
  const conversation = useBookConversation(bookId, bookTitle, "book", readingCursor);
  useReadingAiSurface(bookId, conversation);
  const askAiRequest = useAtomValue(askAiRequestAtom);
  const store = useStore();
  const adoptedHereRef = useRef<string | null>(null);
  const [pendingAttachment, setPendingAttachment] = useState<ChatSelectionAttachment | null>(null);
  const composerRef = useRef<ChatComposerHandle | null>(null);
  const turnRequests = useConversationTurnRequests({ kind: "book", id: bookId }, conversation, composerRef);
  const [transcriptShown, setTranscriptShown] = useState(revealed);
  if (revealed && !transcriptShown) setTranscriptShown(true);

  // Focus the composer when the host reports the panel was just opened (a frame
  // later, after the slide-in has started so focus lands cleanly).
  useEffect(() => {
    if (!focusRequestId) return;
    const origin = causalActor(focusOrigin ?? "user");
    const frame = requestAnimationFrame(() => composerRef.current?.focus(origin));
    return () => cancelAnimationFrame(frame);
  }, [focusRequestId, focusOrigin]);

  // Adopt a dispatch from the reader. A passage goes into the composer for the
  // reader to write around; a prompt is sent as its own turn. The store records
  // the last id taken up (rather than clearing the request) so the shell, which
  // opens this tab off the same dispatch, can't race us, and so a panel that
  // mounts later — the book reopened — does not take it up a second time.
  useEffect(() => {
    if (!askAiRequest || askAiRequest.bookId !== bookId) return;
    if (store.get(askAiAdoptedIdAtom) !== askAiRequest.id) {
      if (askAiRequest.prompt) {
        if (conversation.send(askAiRequest.prompt)) store.set(askAiAdoptedIdAtom, askAiRequest.id);
        return;
      }
      store.set(askAiAdoptedIdAtom, askAiRequest.id);
      adoptedHereRef.current = askAiRequest.id;
      setPendingAttachment(askAiRequest.attachment ?? null);
    }
    // Only the panel that took the passage up focuses for it (again when a
    // development double run of this effect cancelled the first frame).
    if (askAiRequest.prompt || adoptedHereRef.current !== askAiRequest.id) return;
    // Defer focus a frame: the shell switches to this tab off the same dispatch,
    // so the composer may still be in a hidden (display:none) tab panel right now.
    const origin = actorFromEvent(askAiRequest);
    const frame = requestAnimationFrame(() => composerRef.current?.focus(origin));
    return () => cancelAnimationFrame(frame);
  }, [askAiRequest, bookId, conversation, store]);

  function handleSend(text: string, images: import("../lib/chat-types").ChatImageAttachment[] = []) {
    const accepted = conversation.send(text, [...(pendingAttachment ? [pendingAttachment] : []), ...images]);
    if (accepted) setPendingAttachment(null);
    return accepted;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {transcriptShown ? (
        <ChatTranscript
          messages={conversation.messages}
          isLoading={conversation.isLoading}
          loadFailure={conversation.loadFailure}
          onRetryLoad={conversation.retryLoad}
          saveFailure={conversation.saveFailure}
          onRetrySave={conversation.retrySave}
          isStreaming={conversation.isStreaming}
          streamingParts={conversation.streamingParts}
          status={conversation.status}
          onRetry={conversation.retry}
          onEdit={conversation.edit}
        />
      ) : (
        <div className="min-h-0 flex-1" />
      )}
      <ChatTurnRequest request={turnRequests.request} onAccept={turnRequests.accept} onDismiss={turnRequests.dismiss} />
      <ChatComposer
        readerBookId={bookId}
        key={bookId}
        ref={composerRef}
        disabled={conversation.isLoading}
        isStreaming={conversation.isStreaming}
        pendingAttachment={pendingAttachment}
        onRemoveAttachment={() => setPendingAttachment(null)}
        onSend={handleSend}
        onStop={conversation.stop}
      />
    </div>
  );
}
