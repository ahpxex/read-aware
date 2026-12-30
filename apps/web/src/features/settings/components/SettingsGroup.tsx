import { useId, type ReactNode } from "react";
import { InfoTip } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";

type SettingsGroupProps = {
  /** Left out where it would only repeat the page's title or the group's one row. */
  title?: string;
  /** What the reader must know before going through the group. */
  description?: ReactNode;
  /** What the group is about, for a reader who asks: behind a mark after the title, as a row's `hint`. */
  hint?: string;
  /** Trailing element shown next to the title (e.g. a status badge). */
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  headingLevel?: 2 | 3 | 4;
};

/**
 * A titled cluster of related settings rows or controls within a page. Its title
 * is the page's second voice: larger and darker than a field's label, and close
 * to what it names, with the wide gap (`SettingsPage`) above it.
 */
export function SettingsGroup({
  title,
  description,
  hint,
  aside,
  children,
  className,
  headingLevel = 2,
}: SettingsGroupProps) {
  const titleId = useId();
  const HeadingTag = `h${headingLevel}` as "h2" | "h3" | "h4";

  return (
    <section className={cn("min-w-0", className)}>
      {(title || aside) && (
        <div className={cn("flex items-center gap-2", description ? "mb-1" : "mb-3")}>
          {title && (
            <HeadingTag id={titleId} className="min-w-0 text-balance font-sans text-base font-semibold text-fg">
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
      {description && <p className="mb-3 font-sans text-label text-fg-muted">{description}</p>}
      <div className="min-w-0">{children}</div>
    </section>
  );
}
