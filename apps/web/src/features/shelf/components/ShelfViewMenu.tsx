import { useState, type ReactNode } from "react";
import { Rows, SlidersHorizontal, SquaresFour } from "@phosphor-icons/react";
import { CheckboxGroup, ChoiceGroup, Divider, Popover } from "@read-aware/ui";
import { useAtom, useAtomValue } from "jotai";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import { contributionText } from "@/i18n/plugin-text";
import { menuOverflowRowClass } from "@/features/menus";
import { actionEnabled, actionVisible, shelfFacetsAtom } from "@/features/plugins/runtime";
import { shelfScope } from "../state/shelf-scope";
import type { TopNav } from "@/state/ui";
import { useBookLabelChoices } from "../hooks/useBookWords";
import { GROUPS, ownLayout, type ShelfGroup, type ShelfLayout, type ShelfSort } from "../lib/shelf-view";

const LAYOUT_ICONS: { value: ShelfLayout; icon: ReactNode }[] = [
  { value: "grid", icon: <SquaresFour size={15} weight="regular" /> },
  { value: "list", icon: <Rows size={15} weight="regular" /> },
];

const SORT_VALUES: ShelfSort[] = ["recent", "added", "title", "author", "progress"];

type ShelfViewMenuProps = {
  /** The page whose view this is; the library page's unless said otherwise. */
  page?: TopNav;
  /** Render the trigger as a full-width row of the header's dots menu — icon
   *  and label laid out like the plain rows around it — instead of the
   *  compact header icon. */
  menuItem?: boolean;
};

/**
 * The shelf's view menu — layout, grouping and sort. Shelf-wide management
 * (selecting books, managing tags) lives at the end of the header's dots
 * menu instead (`useShelfMoreCommands`).
 */
export function ShelfViewMenu({ page = "shelf", menuItem = false }: ShelfViewMenuProps) {
  const { t } = useTranslation("shelf");
  const { t: tSettings } = useTranslation("settings");
  const [view, setView] = useAtom(shelfScope(page).view);
  const [open, setOpen] = useState(false);
  const label = tSettings("menus.items.viewControl");

  const layoutOptions = LAYOUT_ICONS.map((option) => ({
    ...option,
    label: t(`layout.${option.value}`),
  }));
  const facets = useAtomValue(shelfFacetsAtom);
  const groupOptions = [
    ...GROUPS.map((value): { value: ShelfGroup; label: string } => ({ value, label: t(`group.${value}`) })),
    ...facets
      .filter((facet) => actionVisible(facet) && actionEnabled(facet))
      .map(({ key, title }) => ({ value: key as ShelfGroup, label: contributionText(title) })),
  ];
  // The grouping of a plugin that is not running is kept for when it is; the shelf is flat meanwhile, and says so.
  const group = groupOptions.some(({ value }) => value === view.group) ? view.group : "none";
  const bookLabels = useBookLabelChoices(page);
  const sortOptions = SORT_VALUES.map((value) => ({ value, label: t(`sort.${value}`) }));

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="right"
      className={menuItem ? "block" : undefined}
      // As a menu row the visible label names the button; the header icon
      // has only its accessible name and tooltip.
      triggerLabel={menuItem ? undefined : label}
      triggerTooltip={menuItem ? undefined : label}
      triggerClassName={
        menuItem
          ? cn(menuOverflowRowClass, open && "bg-fg/5 text-fg")
          : "h-7 w-7 items-center justify-center text-fg-muted transition-colors hover:text-fg focus-ring"
      }
      trigger={
        menuItem ? (
          <>
            <span className="text-fg-muted">
              <SlidersHorizontal size={16} weight="regular" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1 truncate">{label}</span>
          </>
        ) : (
          <SlidersHorizontal size={16} weight="regular" aria-hidden="true" />
        )
      }
    >
      <div className="w-56">
        <ChoiceGroup
          label={t("manage.layout")}
          value={ownLayout(view.layout)}
          options={layoutOptions}
          onChange={(layout) => setView({ ...view, layout })}
        />
        <Divider className="-mx-4 my-3" />
        <ChoiceGroup
          layout="list"
          label={t("manage.groupBy")}
          value={group}
          options={groupOptions}
          onChange={(group) => setView({ ...view, group })}
        />
        <Divider className="-mx-4 my-3" />
        <ChoiceGroup
          layout="list"
          label={t("manage.sortBy")}
          value={view.sort}
          options={sortOptions}
          onChange={(sort) => setView({ ...view, sort })}
        />
        {bookLabels.length > 0 && (
          <>
            <Divider className="-mx-4 my-3" />
            <CheckboxGroup
              layout="list"
              label={t("manage.bookLabels")}
              value={bookLabels.flatMap(({ labels, shown }) => (shown ? [labels.key] : []))}
              options={bookLabels.map(({ labels }) => ({ value: labels.key, label: contributionText(labels.title) }))}
              onChange={(shown) =>
                setView({
                  ...view,
                  // Those of a plugin that is not running now keep what was chosen for them.
                  labels: {
                    ...view.labels,
                    ...Object.fromEntries(bookLabels.map(({ labels }) => [labels.key, shown.includes(labels.key)])),
                  },
                })
              }
            />
          </>
        )}
      </div>
    </Popover>
  );
}
