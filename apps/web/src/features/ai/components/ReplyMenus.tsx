import { ArrowBendUpLeft } from "@phosphor-icons/react";
import type { RefObject } from "react";
import { MarkMenu, SelectionMenu, type SelectionOverlayRect } from "@/features/selection";
import type { SelectionActionInput } from "@/features/plugins";
import { useTranslation } from "@/i18n";
import type { AnswerMarks } from "../hooks/useAnswerMarks";
import { useReplyTextActions } from "../hooks/useReplyTextActions";
import type { ReplyTarget } from "../hooks/useReplySelection";
import type { ChatQuoteAttachment } from "../lib/chat-types";

/**
 * The menus over a transcript's words: the reader's own selection bar and mark
 * menu, on the words of the conversation. Words of a saved reply can be
 * highlighted, underlined and answered to; any words can be copied, looked up
 * and handed to plugins. A note is on a book's passage, so none is offered
 * here.
 */
export function ReplyMenus({
  menuRef,
  target,
  anchorRect,
  targetRange,
  onDone,
  marks,
  onQuote,
  book,
}: {
  menuRef: RefObject<HTMLDivElement | null>;
  target: ReplyTarget | null;
  /** Where the target's words are in this overlay; null while they are out of view. */
  anchorRect: SelectionOverlayRect | null;
  targetRange: (target: ReplyTarget) => Range | null;
  /** The action is done with the target. */
  onDone: () => void;
  /** The reader's marks on the replies; without them nothing is marked. */
  marks?: AnswerMarks;
  /** Answer to words of a reply; without it no quote is offered. */
  onQuote?: (quote: ChatQuoteAttachment) => void;
  /** The conversation's book, which plugin actions need. */
  book?: SelectionActionInput["book"];
}) {
  const { t } = useTranslation("ai");
  const marked =
    target?.kind === "mark"
      ? (marks?.byMessage.get(target.messageId)?.find((item) => item.id === target.markId) ?? null)
      : null;
  const words = target?.kind === "words" ? target.words : null;
  const text = words?.text ?? marked?.quote.replace(/\s+/g, " ").trim() ?? "";
  const messageId = words?.messageId ?? marked?.messageId ?? null;
  const { copy, pluginInput, systemText } = useReplyTextActions({
    text,
    context: words?.context,
    book,
    rangeOf: () => target && targetRange(target),
  });

  const ask =
    onQuote && messageId
      ? {
          label: t("chat.quoteReply"),
          Icon: ArrowBendUpLeft,
          run: () => {
            onDone();
            onQuote({ kind: "quote", text, messageId });
          },
        }
      : undefined;
  const mark = (style: "highlight" | "underline") =>
    marks && words?.messageId && words.anchor
      ? () => {
          marks.mark({ messageId: words.messageId!, anchor: words.anchor! }, style);
          onDone();
        }
      : undefined;

  return (
    <div ref={menuRef} className="pointer-events-none absolute inset-0">
      {words && (
        <SelectionMenu
          anchorRect={anchorRect}
          passageKey={text}
          onCopy={copy}
          onHighlight={mark("highlight")}
          onUnderline={mark("underline")}
          ask={ask}
          pluginInput={pluginInput}
          systemText={systemText}
        />
      )}
      {marks && marked && (
        <MarkMenu
          anchorRect={anchorRect}
          passageKey={marked.id}
          activeColor={marked.color}
          onRecolor={(color) => {
            marks.recolor(marked, color);
            onDone();
          }}
          onCopy={copy}
          ask={ask}
          onRemove={() => {
            marks.unmark(marked);
            onDone();
          }}
          pluginInput={pluginInput}
          systemText={systemText}
        />
      )}
    </div>
  );
}
