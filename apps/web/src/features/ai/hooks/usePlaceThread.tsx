import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { InlineError } from "@read-aware/ui";
import type { ThreadExchange } from "@/features/annotations";
import { useTranslation } from "@/i18n";
import { useBookChat } from "../components/BookChatProvider";
import { NoteExchange } from "../components/NoteExchange";
import { ReplyMenus } from "../components/ReplyMenus";
import type { ChatQuoteAttachment } from "../lib/chat-types";
import { quotedRange } from "../lib/reply-selection";
import type { PlaceChat } from "./usePlaceChat";
import { useReplySelection } from "./useReplySelection";
import { useRevealAnswer } from "./useRevealAnswer";

const NO_EXCHANGES: readonly ThreadExchange[] = [];

/** What was said at one place, ready to be shown in a list that scrolls. */
export type PlaceThreadView = {
  exchanges: readonly ThreadExchange[];
  /** The list's scrolling element. */
  listRef: (node: HTMLElement | null) => void;
  list: HTMLElement | null;
  /** What could not be read, or did not reach the store. */
  notice: ReactNode;
  /** The menus over the answers' words, laid over the box that holds the list. */
  menus: ReactNode;
};

/**
 * One place's part of the book's conversation as its surfaces show it, the
 * passage's note card and the notes panel: each question with its answer, the
 * answer kept in view as it comes, and the menus over the answers' words, to
 * mark them and (`onQuote`) to answer to them.
 */
export function usePlaceThread(
  chat: PlaceChat | null,
  onQuote?: (quote: ChatQuoteAttachment) => void,
): PlaceThreadView {
  const { t } = useTranslation(["ai", "common"]);
  const book = useBookChat()?.book;
  const [list, setList] = useState<HTMLElement | null>(null);
  const contentRef = useRef<HTMLElement | null>(null);
  const listRef = useCallback((node: HTMLElement | null) => {
    contentRef.current = node;
    setList(node);
  }, []);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const { target, anchorRect, targetRange, finish, pointAt } = useReplySelection({
    viewport: list,
    contentRef,
    menuRef,
    revision: chat?.marks.byMessage,
  });
  const showQuote = useCallback(
    (quote: ChatQuoteAttachment) => {
      const range = contentRef.current && quotedRange(contentRef.current, quote.messageId, quote.text);
      if (range) pointAt(range);
    },
    [pointAt],
  );
  useRevealAnswer(list, chat?.answering ? (chat.exchanges.at(-1)?.question.id ?? null) : null);

  const said = chat?.exchanges;
  const marks = chat?.marks.byMessage;
  const remove = chat?.remove;
  const exchanges = useMemo(
    () =>
      said?.map((exchange) => ({
        id: exchange.question.id,
        askedAt: exchange.question.createdAt,
        body: <NoteExchange exchange={exchange} marks={marks} onShowQuote={showQuote} />,
        onDelete: exchange.live || !remove ? undefined : () => remove(exchange),
      })) ?? NO_EXCHANGES,
    [said, marks, remove, showQuote],
  );

  const failed = chat?.loadFailure
    ? { title: t("ai:chat.loadFailed"), failure: chat.loadFailure, retry: chat.retryLoad }
    : chat?.saveFailure
      ? { title: t("ai:chat.notSaved"), failure: chat.saveFailure, retry: chat.retrySave }
      : chat?.marks.loadFailure && exchanges.length > 0
        ? { title: t("ai:chat.marksLoadFailed"), failure: chat.marks.loadFailure, retry: chat.marks.retryLoad }
        : null;
  return {
    exchanges,
    listRef,
    list,
    notice: failed && (
      <InlineError
        compact
        title={failed.title}
        onRetry={failed.failure.retryable ? failed.retry : undefined}
        retryLabel={t("common:errorBoundary.retry")}
      >
        {failed.failure.body}
      </InlineError>
    ),
    menus: chat && (
      <ReplyMenus
        menuRef={menuRef}
        target={target}
        anchorRect={anchorRect}
        targetRange={targetRange}
        onDone={finish}
        marks={chat.marks}
        onQuote={onQuote}
        book={book}
      />
    ),
  };
}
