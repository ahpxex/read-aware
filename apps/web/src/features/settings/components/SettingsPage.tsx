import type { ReactNode, Ref } from "react";
import { Breadcrumb, Stack } from "@read-aware/ui";
import { usePhoneViewport } from "@read-aware/ui/media";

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

/**
 * Standard frame for a settings section: serif title, lead description, body
 * stack. On a phone the dialog's top bar already names the page, so the title
 * here is for assistive technology (and a focus target) only.
 */
export function SettingsPage({ title, description, children, headingRef, parent, actions }: SettingsPageProps) {
  const isPhone = usePhoneViewport();
  const heading = (className: string) => (
    <h1 ref={headingRef} tabIndex={headingRef ? -1 : undefined} className={className}>
      {title}
    </h1>
  );
  const lead = description && <p className="font-sans text-sm leading-6 text-fg-muted">{description}</p>;
  const controls = actions && <div className="flex shrink-0 items-center gap-1 pt-0.5">{actions}</div>;
  if (isPhone)
    return (
      <div className="mx-auto max-w-2xl px-6 pt-5 pb-9">
        {heading("sr-only")}
        {(lead || controls) && (
          <header className="mb-6 flex items-start gap-3">
            <div className="min-w-0 flex-1">{lead}</div>
            {controls}
          </header>
        )}
        <Stack className="gap-10">{children}</Stack>
      </div>
    );
  return (
    <div className="mx-auto max-w-2xl px-6 py-9 sm:px-10">
      <header className="mb-7">
        {parent && (
          <Breadcrumb className="mb-3" items={[{ label: parent.label, onClick: parent.onSelect }, { label: title }]} />
        )}
        <div className="flex items-start gap-3">
          {heading("min-w-0 flex-1 font-serif text-2xl text-fg")}
          {controls}
        </div>
        {lead && <div className="mt-1.5">{lead}</div>}
      </header>
      <Stack className="gap-10">{children}</Stack>
    </div>
  );
}
