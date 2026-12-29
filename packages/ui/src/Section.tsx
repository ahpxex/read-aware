import { type ReactNode } from "react";
import { cn } from "./lib/cn";
import { Stack } from "./Stack";

type SectionProps = {
  title?: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
};

/**
 * A titled part of a page: its title is the one a group of settings has, larger
 * and darker than the labels and rows under it.
 */
export function Section({ title, description, actions, children, className }: SectionProps) {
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
            "mb-3 flex flex-wrap justify-between gap-x-4 gap-y-2",
            description ? "items-start" : "items-center",
          )}
        >
          <Stack gap="xs" className={cn("min-w-0", description ? "flex-1 basis-52" : "flex-auto")}>
            {title && <h3 className="text-balance font-sans text-base font-semibold text-fg">{title}</h3>}
            {description && <p className="font-sans text-label text-fg-muted">{description}</p>}
          </Stack>
          {actions && <div className="ml-auto max-w-full">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
