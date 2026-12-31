import { memo } from "react";
import { createPortal } from "react-dom";
import { ArrowsOut, Check, Copy } from "@phosphor-icons/react";
import type { DrawnFigure, Figure } from "@read-aware/core";
import { IconButton, Tooltip } from "@read-aware/ui";
import { useFigureLayout } from "@/features/ai/hooks/useFigureLayout";
import { useFigurePicture } from "@/features/ai/hooks/useFigurePicture";
import { useShowInBook } from "@/features/ai/hooks/useShowInBook";
import { ReaderImageLightbox } from "@/features/reader";
import { useTranslation } from "@/i18n";
import { BookPicture } from "./BookPicture";
import { FigureDrawing } from "./FigureDrawing";

/** A figure inside a reply: one the app draws from what the assistant said is in it, or a picture of the book's own. */
export const ReplyFigure = memo(function ReplyFigure({ figure }: { figure: Figure }) {
  return figure.kind === "picture" ? <BookPicture figure={figure} /> : <DrawnReplyFigure figure={figure} />;
});

function DrawnReplyFigure({ figure }: { figure: DrawnFigure }) {
  const { t } = useTranslation("ai");
  const { frame, frameRef, sampleRef, drawing, layout, type } = useFigureLayout(figure);
  const picture = useFigurePicture(figure, { frame, layout, family: type.family });
  const { showSource } = useShowInBook();
  return (
    <figure
      ref={frameRef}
      data-testid="reply-figure"
      className="group/figure ra-content-type relative m-0 flex w-full flex-col gap-1.5 py-1"
    >
      <span
        ref={sampleRef}
        aria-hidden="true"
        className="pointer-events-none invisible absolute left-0 top-0 whitespace-nowrap"
      >
        Figure 图
      </span>
      <FigureDrawing drawing={drawing} title={figure.title} onShow={(source) => void showSource(source)} />
      <div className="-ml-1.25 flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/figure:opacity-100 pointer-coarse:gap-4 pointer-coarse:py-1 pointer-coarse:opacity-100">
        <Tooltip content={t("chat.figures.enlarge")} align="start">
          <IconButton
            ref={picture.openRef}
            size="sm"
            className="h-6 w-6"
            label={t("chat.figures.enlarge")}
            icon={<ArrowsOut size={14} />}
            onClick={() => void picture.open()}
          />
        </Tooltip>
        <Tooltip content={picture.copied ? t("chat.message.copied") : t("chat.figures.copy")} align="start">
          <IconButton
            size="sm"
            className="h-6 w-6"
            label={t("chat.figures.copy")}
            icon={picture.copied ? <Check size={14} /> : <Copy size={14} />}
            onClick={() => void picture.copy()}
          />
        </Tooltip>
      </div>
      {picture.viewerUrl &&
        createPortal(
          <ReaderImageLightbox src={picture.viewerUrl} alt={figure.title} caption={null} onClose={picture.close} />,
          document.body,
        )}
    </figure>
  );
}
