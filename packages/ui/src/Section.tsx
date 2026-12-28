import { type ReactNode } from "react";
import { Body } from "./typography/Body";
import { Eyebrow } from "./typography/Eyebrow";
import { Stack } from "./Stack";

type SectionProps = {
  title?: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
};

/** A quiet content section whose hierarchy and spacing stay host-owned. */
export function Section({ title, description, actions, children, className }: SectionProps) {
  const hasHeader = Boolean(title || description || actions);

  return (
    <section className={className}>
      {hasHeader && (
        // A lone eyebrow sits level with the actions' center; a description
        // makes the header two lines, and the actions then top-align with it.
        <Stack
          direction="horizontal"
          gap="md"
          align={description ? "start" : "center"}
          justify="between"
          className="mb-3"
        >
          <Stack gap="xs" className="min-w-0">
            {title && <Eyebrow>{title}</Eyebrow>}
            {description && (
              <Body size="sm" className="text-fg-muted">
                {description}
              </Body>
            )}
          </Stack>
          {actions && <div className="shrink-0">{actions}</div>}
        </Stack>
      )}
      {children}
    </section>
  );
}
