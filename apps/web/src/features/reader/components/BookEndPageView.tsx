import { useEffect, useImperativeHandle, useRef, type ReactNode, type Ref } from "react";
import { Button, InlineError } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { describeError, useTranslation, type AppLocale } from "@/i18n";
import { readerPaletteTokens, useReaderPalette, type ReaderTheme } from "@/features/settings";
import type { Colophon as ColophonText } from "../lib/colophon";
import { Colophon } from "./Colophon";

type Props = {
  ref?: Ref<HTMLDivElement>;
  title: string;
  /** Null until its words and the reader's marks are read. */
  colophon: { colophon: ColophonText; locale: AppLocale } | null;
  /** How many passages the reader marked. */
  marks: number;
  marksError: { error: unknown } | null;
  onRetryMarks: () => void;
  /** The page color of the book, which this page has too. */
  theme: ReaderTheme;
  /** Turned back from: it fades off the last page and takes no more input. */
  leaving: boolean;
  /** The fade is over. */
  onLeft: () => void;
  finished: boolean;
  onDeclareFinished: (finished: boolean) => void;
  /** Turn back to the book's last page. */
  onBack: () => void;
  /** Absent where there is no shelf to go to. */
  onCloseReader?: () => void;
  onOpenMarks: () => void;
  onTalk: () => void;
  /** What plugins have to say of the book, under its colophon. */
  sections?: ReactNode;
};

/**
 * The end of a book: its colophon on the book's own paper, and below it the few
 * things there are to do with a book just read. It turns, pans and answers taps
 * like the pages before it (see `FoliateReaderView`).
 */
export function BookEndPageView({
  ref,
  title,
  colophon,
  marks,
  marksError,
  onRetryMarks,
  theme,
  leaving,
  onLeft,
  finished,
  onDeclareFinished,
  onBack,
  onCloseReader,
  onOpenMarks,
  onTalk,
  sections,
}: Props) {
  const { t } = useTranslation(["reader", "common"]);
  const palette = useReaderPalette(theme);
  const surface = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => surface.current!, []);

  // Keys, and a screen reader, are on the page that is shown: the book's text,
  // which had them, lies behind it.
  useEffect(() => {
    if (!leaving) surface.current?.focus({ preventScroll: true });
  }, [leaving]);

  const failure = marksError && describeError(marksError.error, { fallback: t("bookEnd.marksLoadFailed") });
  const link = "h-auto px-0 py-1.5 font-normal whitespace-nowrap text-fg-muted hover:text-fg";

  return (
    <div
      ref={surface}
      role="region"
      aria-label={t("bookEnd.label", { title })}
      tabIndex={-1}
      inert={leaving}
      onAnimationEnd={(event) => {
        if (leaving && event.target === event.currentTarget) onLeft();
      }}
      className={cn(
        "absolute inset-0 z-20 overflow-y-auto overscroll-contain text-fg outline-none",
        // Borders, which scrolling text does not run through: it stops where a phone's own bars begin, as a page of the book does.
        "border-t-[length:var(--ra-safe-top)] border-r-[length:var(--ra-safe-right)] border-b-[length:var(--ra-safe-bottom)] border-l-[length:var(--ra-safe-left)] border-transparent",
        leaving ? "ra-motion-surface-exit pointer-events-none" : "ra-motion-fade-in",
      )}
      style={{ ...readerPaletteTokens(palette), backgroundColor: palette.bg, color: palette.text }}
    >
      <div className="flex min-h-full flex-col items-center gap-10 px-6 pt-12 pb-10">
        <div className="my-auto flex min-h-[21rem] w-full max-w-[36rem] items-center">
          {colophon && <Colophon {...colophon} />}
        </div>
        {sections}
        {failure && (
          <InlineError
            onRetry={failure.retryable ? onRetryMarks : undefined}
            retryLabel={t("common:errorBoundary.retry")}
          >
            {failure.body}
          </InlineError>
        )}
        <div className="flex max-w-full flex-wrap items-center justify-center gap-x-7 gap-y-2">
          {/* Turning back by touch is a swipe, which a screen reader takes for itself. */}
          <Button variant="link" size="sm" className="sr-only pointer-fine:hidden" onClick={onBack}>
            {t("backToBook")}
          </Button>
          {onCloseReader && (
            <Button variant="link" size="sm" className={cn(link, "text-fg")} onClick={onCloseReader}>
              {t("bookEnd.shelf")}
            </Button>
          )}
          {marks > 0 && (
            <Button variant="link" size="sm" className={link} onClick={onOpenMarks}>
              {t("bookEnd.marks", { count: marks })}
            </Button>
          )}
          <Button variant="link" size="sm" className={link} onClick={onTalk}>
            {t("bookEnd.talk")}
          </Button>
          <Button variant="link" size="sm" className={link} onClick={() => onDeclareFinished(!finished)}>
            {finished ? t("bookEnd.notFinished") : t("bookEnd.finished")}
          </Button>
        </div>
      </div>
    </div>
  );
}
