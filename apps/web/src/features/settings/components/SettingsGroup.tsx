import type { ReactNode } from "react";
import { cn } from "@read-aware/ui/cn";

type SettingsGroupProps = {
  /** Left out where it would only repeat the page's title or the group's one row. */
  title?: string;
  description?: ReactNode;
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
  aside,
  children,
  className,
  headingLevel = 2,
}: SettingsGroupProps) {
  const HeadingTag = `h${headingLevel}` as "h2" | "h3" | "h4";

  return (
    <section className={cn("min-w-0", className)}>
      {(title || aside) && (
        <div className={cn("flex items-center gap-2", description ? "mb-1" : "mb-3")}>
          {title && (
            <HeadingTag className="min-w-0 text-balance font-sans text-base font-semibold text-fg">{title}</HeadingTag>
          )}
          {aside}
        </div>
      )}
      {description && <p className="mb-3 font-sans text-label text-fg-muted">{description}</p>}
      <div className="min-w-0">{children}</div>
    </section>
  );
}
