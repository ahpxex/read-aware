import { cn } from "@read-aware/ui/cn";
import { BookOpen } from "@phosphor-icons/react";
import { useTranslation } from "@/i18n";
import type { BookFormat } from "@/features/library/lib/library-types";
import { coverSurface } from "../lib/cover-surface";
import { fileFormatName } from "../lib/file-format-name";
import { coverTitleSize } from "../lib/cover-title-size";

type BookCoverPlaceholderProps = {
  title: string;
  author?: string;
  format?: BookFormat;
  className?: string;
  compact?: boolean;
  /** Something lies over the top left corner (a star, a check): the format stands at the other end of its line. */
  cornerTaken?: boolean;
};

/** One of the surfaces is the page's own color: a hairline keeps the edge of the cover in sight. */
const EDGE = "ring-1 ring-inset ring-border";

export function BookCoverPlaceholder({
  title,
  author,
  format: bookFormat,
  className,
  compact = false,
  cornerTaken = false,
}: BookCoverPlaceholderProps) {
  const format = fileFormatName(bookFormat);
  const { t } = useTranslation("shelf");
  const surface = coverSurface(title);

  // List rows already show the title beside their 44px thumbnail.
  if (compact)
    return (
      <div
        role="img"
        aria-label={t("book.cover", { title })}
        className={cn(
          "flex h-full w-full flex-col items-center justify-center gap-1 overflow-hidden p-0.5",
          EDGE,
          surface.bg,
          surface.title,
          className,
        )}
      >
        <BookOpen size={20} aria-hidden="true" />
        {format && <span className="max-w-full truncate font-sans text-eyebrow font-medium uppercase">{format}</span>}
      </div>
    );

  return (
    <div
      role="img"
      aria-label={t("book.cover", { title })}
      // A size container: the text fits itself to the cover, from a wide
      // desktop shelf to three books across a phone. Set flush left whatever
      // holds it: a button would centre some of the lines and not others.
      className={cn("@container h-full w-full overflow-hidden text-left select-none", EDGE, surface.bg, className)}
    >
      <div className="flex h-full flex-col justify-between p-[10%]">
        {format && (
          <span
            className={cn(
              "font-sans text-eyebrow font-medium uppercase tracking-[0.08em]",
              cornerTaken && "text-right",
              surface.meta,
            )}
          >
            {format}
          </span>
        )}

        <div className="flex min-h-0 flex-1 items-center">
          <span
            className={cn(
              "line-clamp-5 min-w-0 break-words font-serif font-medium leading-snug [text-wrap:balance]",
              // Where the engine has no container units, and the size below is dropped.
              title.length > 48 ? "text-sm" : "text-base",
              surface.title,
            )}
            style={{ fontSize: coverTitleSize(title) }}
          >
            {title}
          </span>
        </div>

        {author && (
          <div className="space-y-2 @max-[8rem]:space-y-1">
            <div className={cn("h-px w-8", surface.rule)} />
            <span
              className={cn(
                "line-clamp-2 block font-sans text-eyebrow leading-tight @max-[8rem]:line-clamp-1",
                surface.meta,
              )}
            >
              {author}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
