import { useState, type ReactNode } from "react";
import { Rows, SlidersHorizontal, SquaresFour } from "@phosphor-icons/react";
import { Button, ChoiceGroup, Divider, Popover } from "@read-aware/ui";
import { useAtom } from "jotai";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "../../../i18n";
import { menuOverflowRowClass } from "../../menus";
import { shelfViewAtom } from "../../../state/ui";
import type { ShelfGroup, ShelfLayout, ShelfSort } from "../lib/shelf-view";
import { useShelfSelection } from "../hooks/useShelfSelection";
import { TagManagerDialog } from "./TagManagerDialog";

const LAYOUT_ICONS: { value: ShelfLayout; icon: ReactNode }[] = [
  { value: "grid", icon: <SquaresFour size={15} weight="regular" /> },
  { value: "list", icon: <Rows size={15} weight="regular" /> },
];

const GROUP_VALUES: ShelfGroup[] = ["none", "status", "author", "format"];
const SORT_VALUES: ShelfSort[] = ["recent", "added", "title", "author", "progress"];

const groupEyebrow = "mb-1.5 font-sans text-[13px] font-medium text-fg-muted";

type ShelfManagementMenuProps = {
  /** Render the trigger as a full-width row of the header's dots menu — icon
   *  and label laid out like the plain rows around it — instead of the
   *  compact header icon. */
  menuItem?: boolean;
};

/**
 * The shelf's management menu — layout, grouping, and sort controls, and the
 * shelf-wide management: selecting books for batch actions, managing tags.
 * Starring is per-book and lives on the cards/rows, not here.
 */
export function ShelfManagementMenu({ menuItem = false }: ShelfManagementMenuProps) {
  const { t } = useTranslation("shelf");
  const { t: tSettings } = useTranslation("settings");
  const [view, setView] = useAtom(shelfViewAtom);
  const { enter } = useShelfSelection();
  const [open, setOpen] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);

  const layoutOptions = LAYOUT_ICONS.map((option) => ({
    ...option,
    label: t(`layout.${option.value}`),
  }));
  const groupOptions = GROUP_VALUES.map((value) => ({ value, label: t(`group.${value}`) }));
  const sortOptions = SORT_VALUES.map((value) => ({ value, label: t(`sort.${value}`) }));

  return (
    <>
      <Popover
        open={open}
        onOpenChange={setOpen}
        align="right"
        className={menuItem ? "block" : undefined}
        // As a menu row the visible label names the button; the header icon
        // has only its accessible name and tooltip.
        triggerLabel={menuItem ? undefined : t("manage.trigger")}
        triggerTooltip={menuItem ? undefined : t("manage.trigger")}
        triggerClassName={
          menuItem
            ? cn(menuOverflowRowClass, open && "bg-fg/5 text-fg")
            : "h-7 w-7 items-center justify-center text-fg-muted transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
        }
        trigger={
          menuItem ? (
            <>
              <span className="text-fg-muted">
                <SlidersHorizontal size={16} weight="regular" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1 truncate">{tSettings("menus.items.viewControl")}</span>
            </>
          ) : (
            <SlidersHorizontal size={16} weight="regular" aria-hidden="true" />
          )
        }
      >
        <div className="w-56">
          <ChoiceGroup
            label={t("manage.layout")}
            value={view.layout}
            options={layoutOptions}
            onChange={(layout) => setView({ ...view, layout })}
          />
          <Divider className="-mx-4 my-3" />
          <ChoiceGroup
            layout="list"
            label={t("manage.groupBy")}
            value={view.group}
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
          <Divider className="-mx-4 my-3" />
          <div className="flex flex-col items-start">
            <p className={groupEyebrow}>{t("manage.management")}</p>
            <Button
              variant="link"
              size="sm"
              onClick={() => {
                enter();
                setOpen(false);
              }}
            >
              {t("manage.selectBooks")}
            </Button>
            <Button
              variant="link"
              size="sm"
              onClick={() => {
                setTagsOpen(true);
                setOpen(false);
              }}
            >
              {t("manage.tags")}
            </Button>
          </div>
        </div>
      </Popover>
      {/* Outside the popover: its content unmounts when it closes. */}
      <TagManagerDialog open={tagsOpen} onClose={() => setTagsOpen(false)} />
    </>
  );
}
