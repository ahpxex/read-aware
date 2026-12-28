import { useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import { useAnswerMarks } from "../hooks/useAnswerMarks";
import { useQuoteReply } from "../hooks/useQuoteReply";
import { useBookConversation } from "../hooks/useBookConversation";
import type { ChatReadingCursor } from "../lib/chat-types";
import { askAiAdoptedIdAtom, askAiRequestAtom } from "../state/chat-intent";
import { withComposerPassage } from "../lib/composer-draft";
import { updateComposerDraftAtom } from "../state/composer-drafts";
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
  const answerMarks = useAnswerMarks(bookId);
  useReadingAiSurface(bookId, conversation);
  const askAiRequest = useAtomValue(askAiRequestAtom);
  const store = useStore();
  const updateDraft = useSetAtom(updateComposerDraftAtom);
  const composerRef = useRef<ChatComposerHandle | null>(null);
  const turnRequests = useConversationTurnRequests({ kind: "book", id: bookId }, conversation, composerRef);
  const [transcriptShown, setTranscriptShown] = useState(revealed);
  if (revealed && !transcriptShown) setTranscriptShown(true);

  const book = useMemo(() => ({ id: bookId, title: bookTitle }), [bookId, bookTitle]);

  const quoteReply = useQuoteReply({ kind: "book", id: bookId }, conversation.messages, composerRef);

  // The caret the last opening asked for, until the panel shows: a hidden
  // (`visibility: hidden`, inert) composer cannot take focus, and an opening
  // that also brings back the reader's dismissed chrome — a note card's
  // follow-up, an Agent or plugin request — reveals the panel only after it.
  const pendingFocus = useRef<DomainActor | null>(null);

  // Focus the composer when the host reports the panel was just opened.
  useEffect(() => {
    if (focusRequestId) pendingFocus.current = causalActor(focusOrigin ?? "user");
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
      const passage = askAiRequest.attachment ?? null;
      updateDraft({ kind: "book", id: bookId }, (draft) => withComposerPassage(draft, passage));
      // The panel that takes the passage up asks for the caret, once: this
      // effect also reruns as the conversation changes.
      pendingFocus.current = actorFromEvent(askAiRequest);
    }
  }, [askAiRequest, bookId, conversation, store, updateDraft]);

  // Hand the caret over once the panel shows, a frame after the slide-in has
  // started so focus lands cleanly (and after the shell has switched to this
  // panel off the same dispatch). The slide-in carries `visibility` with it, and
  // its first frame may still be a hidden one: the caret waits for the composer
  // to be drawn, or the request would be spent on nothing. Declared after the
  // requests above, so a request and the reveal in one commit focus at once.
  useEffect(() => {
    const origin = pendingFocus.current;
    if (!revealed || !origin) return;
    let frame = requestAnimationFrame(function handOver() {
      if (composerRef.current && !composerRef.current.shown()) {
        frame = requestAnimationFrame(handOver);
        return;
      }
      pendingFocus.current = null;
      composerRef.current?.focus(origin);
    });
    return () => cancelAnimationFrame(frame);
  }, [revealed, focusRequestId, focusOrigin, askAiRequest]);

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
          marks={answerMarks}
          onQuote={quoteReply}
          book={book}
        />
      ) : (
        <div className="min-h-0 flex-1" />
      )}
      <ChatTurnRequest
        surface="book"
        request={turnRequests.request}
        onAccept={turnRequests.accept}
        onDismiss={turnRequests.dismiss}
      />
      <ChatComposer
        target={{ kind: "book", id: bookId }}
        readerBookId={bookId}
        ref={composerRef}
        disabled={conversation.isLoading}
        isStreaming={conversation.isStreaming}
        onSend={conversation.send}
        onStop={conversation.stop}
      />
    </div>
  );
}
