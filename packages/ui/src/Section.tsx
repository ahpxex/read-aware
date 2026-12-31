import { type ReactNode } from "react";
import { cn } from "./lib/cn";
import { Stack } from "./Stack";
import { Eyebrow } from "./typography/Eyebrow";

type SectionProps = {
  title?: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  /** Titled like a group of a list, for a narrow panel whose own name is small. */
  quiet?: boolean;
  className?: string;
};

/**
 * A titled part of a page: its title is the one a group of settings has, larger
 * and darker than the labels and rows under it.
 */
export function Section({ title, description, actions, quiet = false, children, className }: SectionProps) {
  const hasHeader = Boolean(title || description || actions);

  return (
    <section className={className}>
      {hasHeader && (
        // Where title and actions do not fit one line, the actions drop to their
        // own rather than squeeze the title. A lone title sits level with their
        // center; over a description, which needs a line's width before it is
        // worth sharing one, they lead from the top.
        <div
          className={cn(
            quiet ? "mb-1.5" : "mb-3",
            "flex flex-wrap justify-between gap-x-4 gap-y-2",
            description ? "items-start" : "items-center",
          )}
        >
          <Stack gap="xs" className={cn("min-w-0", description ? "flex-1 basis-52" : "flex-auto")}>
            {title &&
              (quiet ? (
                <Eyebrow as="h3">{title}</Eyebrow>
              ) : (
                <h3 className="text-balance font-sans text-base font-semibold text-fg">{title}</h3>
              ))}
            {description && <p className="font-sans text-label text-fg-muted">{description}</p>}
          </Stack>
          {actions && <div className="ml-auto max-w-full">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
