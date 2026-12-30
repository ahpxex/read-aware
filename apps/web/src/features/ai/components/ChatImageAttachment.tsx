import { createPortal } from "react-dom";
import { Button, IconButton, InlineError, Skeleton } from "@read-aware/ui";
import { X } from "@phosphor-icons/react";
import { ReaderImageLightbox } from "@/features/reader/components/ReaderImageLightbox";
import { errorCode } from "@read-aware/core";
import { cn } from "@read-aware/ui/cn";
import { describeError, useTranslation } from "@/i18n";
import { loadChatImage } from "../lib/chat-image";
import { useWebImage } from "../hooks/useWebImage";
import type { ChatImageAttachment as Attachment } from "../lib/chat-types";

export function ChatImageAttachment({
  attachment,
  onRemove,
  small = false,
}: {
  attachment: Attachment;
  onRemove?: () => void;
  /** A square just large enough to tell images apart, before they are sent. */
  small?: boolean;
}) {
  const { t } = useTranslation(["ai", "common"]);
  const preview = useWebImage(attachment.cacheKey, attachment.cacheKey, loadChatImage);
  // An image the device no longer holds (or whose bytes are no image) is gone;
  // any other failure to read it may pass, and says why with a retry.
  const gone = preview.failure !== undefined && errorCode(preview.failure) === "ai/invalid-image";
  const failure = preview.failure && !gone ? describeError(preview.failure) : null;
  return (
    // What is wrong with an image needs the room of its words.
    <div className={cn("relative", small && !gone && !failure ? "w-12" : "w-28")}>
      <div
        className={cn(
          "flex items-center justify-center overflow-hidden rounded-mark bg-fill",
          // A failure's words and retry need more room than a thumbnail's frame.
          failure ? "min-h-21 p-1.5" : small && !gone ? "aspect-square rounded-control" : "aspect-[4/3]",
        )}
      >
        {gone ? (
          <InlineError compact>{t("chat.localImageUnavailable")}</InlineError>
        ) : failure ? (
          <InlineError
            compact
            onRetry={failure.retryable ? preview.retry : undefined}
            retryLabel={t("common:errorBoundary.retry")}
          >
            {failure.body}
          </InlineError>
        ) : preview.url ? (
          <Button
            variant="link"
            ref={preview.triggerRef}
            onClick={preview.openViewer}
            aria-label={t("chat.references.openImage", { caption: attachment.name })}
            className="h-full w-full cursor-zoom-in"
          >
            <img
              src={preview.url}
              alt={attachment.name}
              onError={preview.failedImage}
              className={cn("h-full w-full", small ? "object-cover" : "object-contain")}
            />
          </Button>
        ) : (
          <Skeleton className="h-full w-full" />
        )}
      </div>
      {onRemove && (
        <IconButton
          label={t("chat.removeImage")}
          icon={<X size={small ? 10 : 12} />}
          size="sm"
          onClick={onRemove}
          tone={small ? "solid" : "default"}
          className={cn("absolute", small ? "-top-1.5 -right-1.5 h-4.5 w-4.5" : "top-0 right-0 bg-paper")}
        />
      )}
      {preview.viewerUrl &&
        createPortal(
          <ReaderImageLightbox src={preview.viewerUrl} alt={attachment.name} onClose={preview.closeViewer} />,
          document.body,
        )}
    </div>
  );
}
