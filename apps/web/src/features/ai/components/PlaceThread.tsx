import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useSetAtom } from "jotai";
import { CaretLeft } from "@phosphor-icons/react";
import { Button, ScrollArea, Spinner } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { ExchangeEntry, quotePassage, type QuestionThread } from "@/features/annotations";
import { useTranslation } from "@/i18n";
import { useAskAiEnabled } from "../hooks/useAskAiEnabled";
import { usePlaceChat } from "../hooks/usePlaceChat";
import { usePlaceThread } from "../hooks/usePlaceThread";
import { EXCHANGE_ATTR } from "../hooks/useRevealAnswer";
import type { ChatQuoteAttachment } from "../lib/chat-types";
import { withComposerQuote, type ComposerTarget } from "../lib/composer-draft";
import { answerMarkRange } from "../lib/reply-selection";
import { updateComposerDraftAtom } from "../state/composer-drafts";
import { useBookChat } from "./BookChatProvider";
import { ChatComposer, type ChatComposerHandle } from "./ChatComposer";

type PlaceThreadProps = {
  thread: QuestionThread;
  /** The chapter the thread is on, which heads it when no passage does. */
  chapterLabel: string | null;
  /** Open at this mark on one of the answers rather than at the latest question. */
  markId?: string | null;
  onBack: () => void;
  /** Go to the passage in the book. */
  onShowPassage: (cfiRange: string) => void;
};

/**
 * Everything said about one place of the open book, and saying more: the
 * notes panel's view of a thread. It is that part of the book's conversation,
 * so the chat has the same turns, the same answer while it is written and the
 * same marks. The passage heads it and leads back to its page.
 */
export function PlaceThread(props: PlaceThreadProps) {
  const book = useBookChat()?.book;
  return book && <BookPlaceThread bookId={book.id} {...props} />;
}

function BookPlaceThread({
  bookId,
  thread,
  chapterLabel,
  markId = null,
  onBack,
  onShowPassage,
}: PlaceThreadProps & { bookId: string }) {
  const { t } = useTranslation(["ai", "reader"]);
  const place = thread.placeKey;
  const chat = usePlaceChat(place);
  const enabled = useAskAiEnabled();
  const composerRef = useRef<ChatComposerHandle | null>(null);
  const updateDraft = useSetAtom(updateComposerDraftAtom);
  const replyTo = useCallback(
    (quote: ChatQuoteAttachment) => {
      const target: ComposerTarget = { kind: "book", id: bookId, place };
      updateDraft(target, (draft) => withComposerQuote(draft, quote));
      composerRef.current?.focus("user");
    },
    [bookId, place, updateDraft],
  );
  const { exchanges, listRef, list, notice, menus } = usePlaceThread(chat, enabled ? replyTo : undefined);

  // Opened where it was left: at the mark asked for, or at the latest question.
  const opened = useRef(false);
  useLayoutEffect(() => {
    if (!list || opened.current || exchanges.length === 0) return;
    opened.current = true;
    const from = list.getBoundingClientRect();
    const mark = markId && answerMarkRange(list, markId)?.getBoundingClientRect();
    if (mark) {
      list.scrollTop += mark.top - from.top - from.height / 3;
      return;
    }
    const latest = exchanges.length > 1 ? [...list.querySelectorAll(`[${EXCHANGE_ATTR}]`)].at(-1) : null;
    if (latest) list.scrollTop += latest.getBoundingClientRect().top - from.top;
  }, [list, exchanges.length, markId]);

  // The row that opened the thread is out of reach under it: a keyboard goes
  // on from the way back, and from the row again once the thread is closed.
  const backRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const opener = document.activeElement;
    if (!(opener instanceof HTMLElement) || opener === document.body || opener instanceof HTMLIFrameElement) return;
    backRef.current?.focus({ preventScroll: true });
    return () => opener.focus({ preventScroll: true });
  }, []);

  if (!chat) return null;
  return (
    <div role="group" aria-label={t("note.threadLabel")} className="relative flex h-full min-h-0 flex-col font-sans">
      <div className="shrink-0 px-2 pt-2">
        <Button ref={backRef} variant="ghost" size="sm" onClick={onBack} className="gap-1 px-2 text-fg-muted">
          <CaretLeft size={14} aria-hidden="true" />
          {t("reader:marks.allNotes")}
        </Button>
      </div>
      <ScrollArea ref={listRef} className="min-h-0 flex-1 overflow-x-hidden px-4 pb-4 pt-2">
        {thread.cfiRange ? (
          // oxlint-disable-next-line react/forbid-elements -- the quoted passage itself is the way back to its page
          <button
            type="button"
            title={t("note.showPassage")}
            onClick={() => onShowPassage(thread.cfiRange!)}
            className="mb-2 block w-full border-l-2 border-border-strong pl-2.5 text-left text-[13px] leading-relaxed text-fg-muted transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
          >
            <span className="line-clamp-4">{quotePassage(thread.text)}</span>
          </button>
        ) : (
          chapterLabel && <p className="mb-2 text-[13px] leading-relaxed text-fg-muted">{chapterLabel}</p>
        )}
        {chat.isLoading && exchanges.length === 0 ? (
          <div className="flex justify-center py-6">
            <Spinner size="sm" label={t("chat.loadingConversation")} />
          </div>
        ) : (
          <ul className="-mx-1 flex flex-col gap-2">
            {exchanges.map((exchange) => (
              <ExchangeEntry key={exchange.id} exchange={exchange} />
            ))}
          </ul>
        )}
        {notice && <div className="mt-2">{notice}</div>}
      </ScrollArea>
      {enabled && (
        <>
          <p
            className={cn("px-4 pb-2 text-[11px] text-fg-subtle", !chat.answeringElsewhere && "sr-only")}
            aria-live="polite"
          >
            {chat.answeringElsewhere && t("note.talkBusy")}
          </p>
          <ChatComposer
            ref={composerRef}
            target={{ kind: "book", id: bookId, place }}
            placeholder={t("note.talkMore")}
            isStreaming={chat.answering}
            disabled={chat.isLoading || chat.answeringElsewhere}
            onSend={chat.send}
            onStop={chat.stop}
          />
        </>
      )}
      {menus}
    </div>
  );
}
