import { ArrowBendUpLeft, X } from "@phosphor-icons/react";
import { IconButton } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { ChatQuoteAttachment, ChatSelectionAttachment } from "../lib/chat-types";

/**
 * Words the next message is about, on one line over the composer's field: the
 * passage, set as the book's own, or words of an earlier reply it answers to.
 * The sent turn shows more of them (`AttachmentChip`).
 */
export function ComposerAttachment({
  attachment,
  onRemove,
}: {
  attachment: ChatSelectionAttachment | ChatQuoteAttachment;
  onRemove: () => void;
}) {
  const { t } = useTranslation("ai");
  const quote = attachment.kind === "quote";
  return (
    <div className="flex items-center gap-1.5 pl-1 text-fg-muted">
      {quote && <ArrowBendUpLeft size={13} aria-hidden="true" className="shrink-0 text-fg-subtle" />}
      <span title={attachment.text} className="min-w-0 flex-1 truncate font-serif text-label">
        {attachment.text}
      </span>
      <IconButton
        label={t(quote ? "chat.removeQuote" : "chat.removePassage")}
        size="sm"
        onClick={onRemove}
        className="-my-1 shrink-0 text-fg-subtle pointer-coarse:w-9"
        icon={<X size={12} aria-hidden="true" />}
      />
    </div>
  );
}
