import type { ReactNode, Ref } from "react";
import { Breadcrumb, Stack } from "@read-aware/ui";

type SettingsPageProps = {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
  /** The page one level up, for a page nested under a section (a plugin's page under Plugins). */
  parent?: { label: string; onSelect: () => void };
  /** Controls about the page itself, at the title's trailing edge (a plugin page's pin). */
  actions?: ReactNode;
};

/** Standard frame for a settings section: serif title, lead description, body stack. */
export function SettingsPage({ title, description, children, headingRef, parent, actions }: SettingsPageProps) {
  return (
    <div className="mx-auto max-w-2xl px-6 py-9 sm:px-10">
      <header className="mb-7">
        {parent && (
          <Breadcrumb className="mb-3" items={[{ label: parent.label, onClick: parent.onSelect }, { label: title }]} />
        )}
        <div className="flex items-start gap-3">
          <h1
            ref={headingRef}
            tabIndex={headingRef ? -1 : undefined}
            className="min-w-0 flex-1 font-serif text-2xl text-fg"
          >
            {title}
          </h1>
          {actions && <div className="flex shrink-0 items-center gap-1 pt-0.5">{actions}</div>}
        </div>
        {description && <p className="mt-1.5 font-sans text-sm leading-6 text-fg-muted">{description}</p>}
      </header>
      <Stack gap="xl">{children}</Stack>
    </div>
  );
}
