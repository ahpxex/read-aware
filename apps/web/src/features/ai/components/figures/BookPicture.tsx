import { useCallback } from "react";
import { createPortal } from "react-dom";
import { AppError, type PictureFigure } from "@read-aware/core";
import { Button, Caption, InlineError, Skeleton } from "@read-aware/ui";
import { useShowInBook } from "@/features/ai/hooks/useShowInBook";
import { useWebImage } from "@/features/ai/hooks/useWebImage";
import { readBookImage } from "@/features/library";
import { ReaderImageLightbox } from "@/features/reader";
import { describeError, useTranslation } from "@/i18n";

/** One of the book's own pictures, as wide as the reply, over the name of its place in the book. */
export function BookPicture({ figure }: { figure: PictureFigure }) {
  const { t } = useTranslation(["ai", "common"]);
  const { bookId, contentVersion, sectionIndex, index } = figure.image;
  const load = useCallback(
    async (_key: string, signal?: AbortSignal) => {
      const found = await readBookImage({ image: { bookId, contentVersion, sectionIndex, index } }, signal);
      if (found.status !== "ready")
        throw new AppError("library/range-not-found", `The book's picture is ${found.status}`);
      return found.blob;
    },
    [bookId, contentVersion, sectionIndex, index],
  );
  const image = useWebImage(`${bookId}/${contentVersion}/${sectionIndex}/${index}`, undefined, load);
  const { showLocation } = useShowInBook();
  const { location, place } = figure;
  return (
    <figure className="m-0 flex w-full flex-col items-start gap-1.5 py-1" data-testid="reply-picture">
      {image.failed ? (
        <InlineError
          compact
          onRetry={image.failure && describeError(image.failure).retryable ? image.retry : undefined}
          retryLabel={t("common:errorBoundary.retry")}
        >
          {t("chat.references.imageUnavailable")}
        </InlineError>
      ) : image.url ? (
        <Button
          variant="link"
          ref={image.triggerRef}
          onClick={image.openViewer}
          className="max-w-full cursor-zoom-in"
          aria-label={t("chat.references.openImage", { caption: figure.title })}
        >
          <img
            src={image.url}
            alt={figure.title}
            onError={image.failedImage}
            className="block max-h-[32rem] max-w-full rounded-mark object-contain"
          />
        </Button>
      ) : (
        <Skeleton className="aspect-[3/2] w-full" aria-label={t("chat.references.imageLoading")} />
      )}
      {place && (
        <figcaption>
          {location ? (
            <Button
              variant="link"
              className="text-left text-caption font-normal text-fg-subtle"
              aria-label={t("chat.figures.showInBook", { item: place })}
              onClick={() => void showLocation(location)}
            >
              {place}
            </Button>
          ) : (
            <Caption>{place}</Caption>
          )}
        </figcaption>
      )}
      {image.viewerUrl &&
        createPortal(
          <ReaderImageLightbox src={image.viewerUrl} alt={figure.title} onClose={image.closeViewer} />,
          document.body,
        )}
    </figure>
  );
}
