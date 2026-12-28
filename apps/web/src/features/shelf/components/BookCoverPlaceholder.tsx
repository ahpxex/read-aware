import { cn } from "@read-aware/ui/cn";
import { BookOpen } from "@phosphor-icons/react";
import { useTranslation } from "@/i18n";
import type { BookFormat } from "@/features/library/lib/library-types";
import { coverTitleSize } from "../lib/cover-title-size";

type BookCoverPlaceholderProps = {
  title: string;
  author?: string;
  format?: BookFormat;
  className?: string;
  compact?: boolean;
};

/**
 * Monochrome, paper-toned surfaces (editorial restraint: stone palette only,
 * no gradients or color). A deterministic pick keyed on the title gives each
 * cover-less book a stable, recognizable tone — the point of a cover — without
 * a random network image (which is also blocked by the desktop CSP).
 */
const SURFACES = [
  // Meta text reads at 4.5:1 or more on its surface (stone-500 on stone-100 is 4.4).
  { bg: "bg-stone-100", title: "text-stone-800", meta: "text-stone-600", rule: "bg-stone-300" },
  { bg: "bg-stone-200", title: "text-stone-800", meta: "text-stone-600", rule: "bg-stone-400" },
  { bg: "bg-stone-50", title: "text-stone-700", meta: "text-stone-500", rule: "bg-stone-300" },
  { bg: "bg-stone-300", title: "text-stone-900", meta: "text-stone-600", rule: "bg-stone-400" },
  { bg: "bg-stone-700", title: "text-stone-50", meta: "text-stone-300", rule: "bg-stone-500" },
  { bg: "bg-stone-800", title: "text-stone-100", meta: "text-stone-400", rule: "bg-stone-600" },
] as const;

/** Stable djb2 hash so a given title always maps to the same surface. */
function surfaceForTitle(seed: string) {
  let hash = 5381;
  for (let index = 0; index < seed.length; index += 1) {
    hash = ((hash << 5) + hash + seed.charCodeAt(index)) >>> 0;
  }
  return SURFACES[hash % SURFACES.length];
}

export function BookCoverPlaceholder({ title, author, format, className, compact = false }: BookCoverPlaceholderProps) {
  const { t } = useTranslation("shelf");
  const surface = surfaceForTitle(title || "Untitled");

  // List rows already show the title beside their 44px thumbnail.
  if (compact)
    return (
      <div
        role="img"
        aria-label={t("book.cover", { title })}
        className={cn(
          "flex h-full w-full flex-col items-center justify-center gap-1 overflow-hidden p-1",
          surface.bg,
          surface.title,
          className,
        )}
      >
        <BookOpen size={20} aria-hidden="true" />
        {format && (
          <span className="max-w-full truncate font-sans text-[9px] font-medium uppercase tracking-[0.08em]">
            {format}
          </span>
        )}
      </div>
    );

  return (
    <div
      role="img"
      aria-label={t("book.cover", { title })}
      // A size container: the text fits itself to the cover, from a wide
      // desktop shelf to three books across a phone. Set flush left whatever
      // holds it: a button would centre some of the lines and not others.
      className={cn("@container h-full w-full overflow-hidden text-left select-none", surface.bg, className)}
    >
      <div className="flex h-full flex-col justify-between p-[10%]">
        {format && (
          <span className={cn("font-sans text-[10px] font-medium uppercase tracking-[0.08em]", surface.meta)}>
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
                "line-clamp-2 block font-sans text-[11px] leading-tight @max-[8rem]:line-clamp-1",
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
