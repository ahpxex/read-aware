import { useCallback } from "react";
import { createPortal } from "react-dom";
import { useAtomValue, useSetAtom } from "jotai";
import { Select } from "@read-aware/ui";
import { CORE_DESTINATIONS } from "@/features/menus";
import { formatNumber, useTranslation } from "@/i18n";
import type { TopNav } from "@/state/ui";
import { pageTitleSlotAtom } from "../state/page-title-slot";

/** The header's place for the title of `page`. Mount it with the page as its key, so none keeps another's title. */
export function PageTitleSlot({ page }: { page: TopNav }) {
  const setSlot = useSetAtom(pageTitleSlotAtom);
  const place = useCallback(
    (element: HTMLDivElement) => {
      setSlot({ page, element });
      return () => setSlot((slot) => (slot?.element === element ? null : slot));
    },
    [page, setSlot],
  );
  return <div ref={place} className="flex min-w-0 pl-1" />;
}

export type PageTitleChoice = {
  /** What is chosen between, for a screen reader. */
  label: string;
  value: string;
  options: { value: string; label: string; count: number }[];
  onChange: (value: string) => void;
};

type PageTitleProps = {
  page: TopNav;
  /** What the page shows; its own name when that is not known. */
  text?: string;
  /** What else it can show, chosen from the title itself; with nothing to choose from the title is only text. */
  choice?: PageTitleChoice;
};

/**
 * What a page shows at the moment, as its title in a phone's header: the
 * collection, the conversation, the book whose notes these are. The bar at the
 * bottom already says which page it is, so here only a screen reader hears
 * that. Rendered by the page, which has all of it at hand; it draws nothing
 * where the header has no place for it (`usePageTitleInHeader`).
 */
export function PageTitle({ page, text, choice }: PageTitleProps) {
  const { t } = useTranslation("nav");
  const slot = useAtomValue(pageTitleSlotAtom);
  if (slot?.page !== page) return null;
  const destination = CORE_DESTINATIONS.find(({ topNav }) => topNav === page);
  const name = destination ? t(`header.${destination.labelKey}`) : "";
  return createPortal(
    // Not an h1, which may not hold the select's elements.
    <div role="heading" aria-level={1} className="ra-motion-fade-in flex min-w-0 items-center">
      {text !== undefined && <span className="sr-only">{name}, </span>}
      {choice && choice.options.length > 1 ? (
        <Select
          variant="title"
          ariaLabel={choice.label}
          className="min-w-0"
          value={choice.value}
          onChange={choice.onChange}
          options={choice.options.map(({ value, label, count }) => ({
            value,
            label,
            accessory: (
              <span className="shrink-0 font-sans text-xs tabular-nums text-fg-subtle">{formatNumber(count)}</span>
            ),
          }))}
        />
      ) : (
        <span className="truncate font-serif text-xl text-fg">{text ?? name}</span>
      )}
    </div>,
    slot.element,
  );
}
