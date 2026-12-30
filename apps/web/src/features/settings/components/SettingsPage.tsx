import type { ReactNode, Ref } from "react";
import { CaretLeft } from "@phosphor-icons/react";
import { Button, Stack } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { usePhoneViewport } from "@read-aware/ui/media";
import { useSettingsNavigation } from "../state/settings-navigation-context";

type SettingsPageProps = {
  /**
   * The rail already names a section, so there it is for assistive technology
   * alone; it shows on a page nested in a section, and beside `description` or
   * `actions`, which are about what it names (a pinned plugin's page).
   */
  title: string;
  /** What the page is about, where its name does not say it. */
  description?: ReactNode;
  /**
   * What a section starts with, where it has something to say or show before
   * its plates: how things stand (`SettingsOpening`), or a picture of what is
   * chosen here.
   */
  opening?: ReactNode;
  /** The opening stays in view while the page scrolls under it: it shows what the controls do. */
  pinned?: boolean;
  children: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
  /** Controls about the page itself, at the title's trailing edge (a plugin page's switch and pin). */
  actions?: ReactNode;
};

/**
 * Standard frame for a settings page: the plates (`SettingsGroup`), under an
 * opening where a section has one, or under the serif title where the page
 * needs one (`title`). On a phone the dialog's top bar already names the
 * page, so a title here is for assistive technology (and a focus target) only.
 */
export function SettingsPage({
  title,
  description,
  opening,
  pinned,
  children,
  headingRef,
  actions,
}: SettingsPageProps) {
  const isPhone = usePhoneViewport();
  const { parent, motionClassName } = useSettingsNavigation();
  const heading = (className: string) => (
    <h1 ref={headingRef} tabIndex={-1} className={cn("outline-none", className)}>
      {title}
    </h1>
  );
  const lead = description && <p className="text-pretty font-sans text-label text-fg-muted">{description}</p>;
  const controls = actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>;
  const titled = !opening && Boolean(parent || lead || controls);
  const body = <Stack className="gap-6.5">{children}</Stack>;
  // The negative margins bleed the opaque backdrop to the page's edges, covering
  // the controls that scroll underneath, and a pixel of it runs over the top
  // edge: where that edge falls between two pixels of the screen, a sliver of
  // the controls would show above it. It ends short of what follows, whose focus
  // ring, and the room a finger has above it, it would cover.
  const pinnedClassName =
    pinned && "sticky -top-px z-10 mb-1.5 pointer-coarse:mb-2.5 bg-[var(--ra-main-surface-color)] pt-px pb-4.5";
  if (isPhone)
    return (
      <div className={cn("mx-auto max-w-2xl px-5 pt-5 pb-9", motionClassName)}>
        {heading("sr-only")}
        {opening ? (
          <header className={cn("pt-1 pb-6", pinned && "-mx-5 px-5", pinnedClassName)}>{opening}</header>
        ) : (
          (lead || controls) && (
            <header className="mb-5 flex items-start gap-3">
              <div className="min-w-0 flex-1">{lead}</div>
              {controls}
            </header>
          )
        )}
        {body}
      </div>
    );
  return (
    <div className={cn("mx-auto max-w-2xl px-9 pb-10", motionClassName)}>
      {!titled ? (
        <>
          {heading("sr-only")}
          {opening && <header className={cn("pb-6", pinned && "-mx-9 px-9", pinnedClassName)}>{opening}</header>}
        </>
      ) : (
        <header className="pb-5.5">
          {parent && (
            <Button
              variant="link"
              className="-ml-0.75 mb-1 h-auto gap-1 text-label font-normal text-fg-muted hover:text-fg hover:no-underline"
              onClick={parent.onSelect}
            >
              <CaretLeft size={12} aria-hidden="true" />
              {parent.label}
            </Button>
          )}
          <div className="flex items-center gap-3">
            {heading("min-w-0 flex-1 text-balance font-serif text-2xl text-fg")}
            {controls}
          </div>
          {lead && <div className="mt-1">{lead}</div>}
        </header>
      )}
      {body}
    </div>
  );
}
