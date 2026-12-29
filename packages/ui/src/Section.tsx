import { type ReactNode } from "react";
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
        // A lone title sits level with the actions' center; a description
        // makes the header two lines, and the actions then top-align with it.
        <Stack
          direction="horizontal"
          gap="md"
          align={description ? "start" : "center"}
          justify="between"
          className="mb-3"
        >
          <Stack gap="xs" className="min-w-0">
            {title && <h3 className="text-balance font-sans text-base font-semibold text-fg">{title}</h3>}
            {description && <p className="font-sans text-label text-fg-muted">{description}</p>}
          </Stack>
          {actions && <div className="shrink-0">{actions}</div>}
        </Stack>
      )}
      {children}
    </section>
  );
}
