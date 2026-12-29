import { ArrowBendUpLeft, Quotes, X } from "@phosphor-icons/react";
import { IconButton } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import type { ChatQuoteAttachment, ChatSelectionAttachment } from "../lib/chat-types";

const TEXT_CLASS = "line-clamp-3 min-w-0 flex-1 text-caption leading-snug text-fg-muted";

/**
 * Words a question is about: a passage of the book ("Talk this over"), or
 * words of an earlier reply it answers to. Shown in the composer (with a
 * remove button) before sending, and again on the user turn it was attached
 * to, where a quote leads back to its reply (`onShow`).
 */
export function AttachmentChip({
  attachment,
  onRemove,
  onShow,
  className,
}: {
  attachment: ChatSelectionAttachment | ChatQuoteAttachment;
  onRemove?: () => void;
  onShow?: () => void;
  className?: string;
}) {
  const { t } = useTranslation("ai");
  const quote = attachment.kind === "quote";
  const Icon = quote ? ArrowBendUpLeft : Quotes;
  return (
    <div className={cn("flex items-start gap-1.5 rounded-control bg-fill px-2.5 py-1.5", className)}>
      <Icon
        size={12}
        weight={quote ? "regular" : "fill"}
        aria-hidden="true"
        className="mt-0.5 shrink-0 text-fg-subtle"
      />
      {onShow ? (
        // oxlint-disable-next-line react/forbid-elements -- the quoted words themselves are the control, wrapped over up to three lines
        <button
          type="button"
          title={t("chat.showQuote")}
          onClick={onShow}
          className={cn(
            TEXT_CLASS,
            "cursor-pointer rounded-mark text-left transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg",
          )}
        >
          {attachment.text}
        </button>
      ) : (
        <span className={TEXT_CLASS}>{attachment.text}</span>
      )}
      {onRemove && (
        <IconButton
          label={t(quote ? "chat.removeQuote" : "chat.removePassage")}
          size="sm"
          onClick={onRemove}
          className="-my-0.5 -mr-1 shrink-0 text-fg-subtle hover:text-fg"
          icon={<X size={12} weight="regular" aria-hidden="true" />}
        />
      )}
    </div>
  );
}
