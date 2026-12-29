import { useCallback, useEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useAtomValue, useSetAtom } from "jotai";
import { SearchField, Select, TitleButton, useEscapeLayer } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { CORE_DESTINATIONS } from "@/features/menus";
import { formatNumber, useTranslation } from "@/i18n";
import type { TopNav } from "@/state/ui";
import { pageTitleSlotAtom } from "../state/page-title-slot";

/**
 * The header's place for the title of `page`. Mount it with the page as its
 * key, so none keeps another's title. `wide` gives it all the room there is,
 * for the page's search field.
 */
export function PageTitleSlot({ page, wide = false }: { page: TopNav; wide?: boolean }) {
  const setSlot = useSetAtom(pageTitleSlotAtom);
  const place = useCallback(
    (element: HTMLDivElement) => {
      setSlot({ page, element });
      return () => setSlot((slot) => (slot?.element === element ? null : slot));
    },
    [page, setSlot],
  );
  return <div ref={place} className={cn("flex min-w-0 pl-1", wide && "flex-1")} />;
}

export type PageTitleChoice = {
  /** What is chosen between, for a screen reader. */
  label: string;
  value: string;
  /** Neighbours of the same `group` are listed under its name; the count is left out while it is not known. */
  options: { value: string; label: string; count?: number; group?: string }[];
  onChange: (value: string) => void;
};

/**
 * A list the page draws itself, for what a plain choice cannot hold (the
 * conversations, searched and deleted in place). The title opens it and is
 * what it drops from (`Palette`'s `anchorRef`).
 */
export type PageTitleList = {
  /** What it lists, for a screen reader. */
  label: string;
  open: boolean;
  onOpen: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
};

export type PageTitleSearch = {
  /** Opened from the header's search icon (`HeaderPageSearch`). */
  open: boolean;
  label: string;
  placeholder?: string;
  query: string;
  onQueryChange: (query: string) => void;
  /** Puts the search away, and its query with it. */
  onClose: () => void;
  closeLabel: string;
};

type PageTitleProps = {
  page: TopNav;
  /** What the page shows; its own name when that is not known. */
  text?: string;
  /** What else it can show, chosen from the title itself; with nothing to choose from the title is only text. */
  choice?: PageTitleChoice;
  /** The same, from a list the page draws itself; give it only when it has something to show. */
  list?: PageTitleList;
  /** The page's own search: while it is open its field stands in the title's place. */
  search?: PageTitleSearch;
};

/**
 * What a page shows at the moment, as its title in a phone's header: the
 * collection, the conversation, the book whose notes these are. The bar at the
 * bottom already says which page it is, so here only a screen reader hears
 * that. Rendered by the page, which has all of it at hand; it draws nothing
 * where the header has no place for it (`usePageTitleInHeader`).
 */
export function PageTitle({ page, text, choice, list, search }: PageTitleProps) {
  const { t } = useTranslation("nav");
  const slot = useAtomValue(pageTitleSlotAtom);
  const searching = search?.open ?? false;
  const fieldRef = useRef<HTMLInputElement>(null);
  // Only a search opened just now takes the focus: one the page comes back to
  // would raise the keyboard over what it found.
  const wasSearching = useRef(searching);
  useEffect(() => {
    if (searching && !wasSearching.current) fieldRef.current?.focus();
    wasSearching.current = searching;
  }, [searching]);
  if (slot?.page !== page) return null;
  const destination = CORE_DESTINATIONS.find(({ topNav }) => topNav === page);
  const name = destination ? t(`header.${destination.labelKey}`) : "";
  if (search?.open)
    return createPortal(
      <>
        <h1 className="sr-only">
          {name}
          {text !== undefined && `, ${text}`}
        </h1>
        <PageSearchField search={search} fieldRef={fieldRef} />
      </>,
      slot.element,
    );
  return createPortal(
    // Not an h1, which may not hold the select's elements.
    <div role="heading" aria-level={1} className="ra-motion-fade-in flex min-w-0 items-center">
      {text !== undefined && <span className="sr-only">{name}, </span>}
      {list ? (
        <TitleButton ref={list.triggerRef} open={list.open} aria-description={list.label} onClick={list.onOpen}>
          {text ?? name}
        </TitleButton>
      ) : choice && choice.options.length > 1 ? (
        <Select
          variant="title"
          ariaLabel={choice.label}
          className="min-w-0"
          value={choice.value}
          onChange={choice.onChange}
          options={choice.options.map(({ value, label, count, group }) => ({
            value,
            label,
            group,
            accessory: count !== undefined && (
              <>
                {/* Read as "Walden, 2", not "Walden2". */}
                <span className="sr-only">, </span>
                <span className="shrink-0 font-sans text-caption tabular-nums text-fg-subtle">
                  {formatNumber(count)}
                </span>
              </>
            ),
          }))}
        />
      ) : (
        <span className="truncate font-serif text-lg text-fg">{text ?? name}</span>
      )}
    </div>,
    slot.element,
  );
}

function PageSearchField({
  search,
  fieldRef,
}: {
  search: PageTitleSearch;
  fieldRef: RefObject<HTMLInputElement | null>;
}) {
  // Escape with the focus elsewhere puts the search away before it leaves the page.
  useEscapeLayer(true, search.onClose);
  return (
    <SearchField
      ref={fieldRef}
      variant="plain"
      className="ra-motion-fade-in min-w-0 flex-1"
      label={search.label}
      placeholder={search.placeholder ?? search.label}
      enterKeyHint="search"
      value={search.query}
      onChange={(event) => search.onQueryChange(event.target.value)}
      onKeyDown={(event) => {
        // The list follows the typing; the keyboard's search key only makes room for it.
        if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur();
      }}
      onDismiss={search.onClose}
      dismissLabel={search.closeLabel}
    />
  );
}
