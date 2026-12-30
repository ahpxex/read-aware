import { useId, type ReactNode } from "react";
import { InfoTip } from "./InfoTip";
import { cn } from "./lib/cn";
import { Plate } from "./Plate";

type SettingsGroupProps = {
  /** Left out only where the group is all its page holds, so that the page's title names it. */
  title?: string;
  /** What the reader must know before going through the group. */
  description?: ReactNode;
  /** What the group is about, for a reader who asks: behind a mark after the title, as a row's `hint`. */
  hint?: string;
  /** Trailing element shown next to the title (e.g. a status badge). */
  aside?: ReactNode;
  /** The rows, on one plate; `bare` for what stands on the page itself or brings plates of its own. */
  children: ReactNode;
  bare?: boolean;
  className?: string;
  headingLevel?: 2 | 3 | 4;
};

/**
 * One plate of related settings, with its name in small print above it. Where a
 * page has several, every one has its name: a plate without reads as a mistake.
 */
export function SettingsGroup({
  title,
  description,
  hint,
  aside,
  children,
  bare = false,
  className,
  headingLevel = 2,
}: SettingsGroupProps) {
  const titleId = useId();
  const HeadingTag = `h${headingLevel}` as "h2" | "h3" | "h4";

  return (
    <section aria-labelledby={title ? titleId : undefined} className={cn("min-w-0", className)}>
      {(title || aside) && (
        <div className={cn("flex min-h-5 items-center gap-2", description ? "mb-0.5" : "mb-2")}>
          {title && (
            <HeadingTag id={titleId} className="min-w-0 text-balance font-sans text-label font-medium text-fg-muted">
              {title}
            </HeadingTag>
          )}
          {title && hint && (
            <InfoTip labelledBy={titleId} className="-ml-1">
              {hint}
            </InfoTip>
          )}
          {aside}
        </div>
      )}
      {description && (
        <p className="mb-2 text-pretty font-sans text-caption text-fg-subtle pointer-coarse:text-label">
          {description}
        </p>
      )}
      {bare ? <div className="min-w-0">{children}</div> : <Plate>{children}</Plate>}
    </section>
  );
}
