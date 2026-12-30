/**
 * The generic vertical-dots overflow menu every customizable surface shares:
 * items the user didn't place inline live here, core and plugin alike.
 * Each entry names its own row kind — a plain action, a widget that is the
 * whole row, or a label with a control beside it — so a widget never falls
 * into a layout it was not built for.
 */
import { Check, DotsThreeVertical } from "@phosphor-icons/react";
import { Fragment, useState, type ReactElement, type ReactNode } from "react";
import { Button, buttonClassName, Divider, Popover } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";

/** A plain action: runs, then closes the menu. The surface decides what
 *  running means (callback, dialog, navigation). */
export type MenuOverflowAction = {
  id: string;
  label: string;
  icon?: ReactNode;
  run: () => void;
  /** Renders the row inert (e.g. import while an import is running). */
  disabled?: boolean;
  checked?: boolean;
  row?: never;
  accessory?: never;
};

/**
 * A widget that IS the row — typically a popover whose trigger opens it. It
 * renders the whole row itself, styling its trigger with
 * `menuOverflowRowClass`, so it reads like the plain rows around it. Its
 * panel opens from inside this menu, which stays open.
 */
export type MenuOverflowRow = {
  id: string;
  row: ReactElement;
  run?: never;
  accessory?: never;
};

/**
 * A label and icon with a control beside them — for a control that is NOT the
 * row's own action (a switch, a count). Never a popover trigger standing in
 * for the row: that repeats the row's icon and leaves the label dead; use
 * `row` for it.
 */
export type MenuOverflowAccessory = {
  id: string;
  label: string;
  icon?: ReactNode;
  accessory: ReactElement;
  run?: never;
  row?: never;
};

export type MenuOverflowEntry = MenuOverflowAction | MenuOverflowRow | MenuOverflowAccessory;

const ROW_CLASS = "w-full justify-start rounded-control px-2 text-left pointer-coarse:h-11";

/** An action of a dense bar (the selection menu) on a touch screen: as tall as a fingertip, a full bar of them as wide as a phone. */
export const FINGER_SIZE = "pointer-coarse:h-11 pointer-coarse:w-10 pointer-coarse:[&_svg]:size-[18px]";

/** The plain action row's button styling, for a `row` widget's trigger. Lay
 *  out the trigger content like a plain row — the icon in a `text-fg-muted`
 *  span, then the label in a `min-w-0 flex-1 truncate` span. */
export const menuOverflowRowClass = buttonClassName({ variant: "ghost", size: "sm", className: ROW_CLASS });

type MenuOverflowProps = {
  /** The user-arranged items that do not show inline (and, at narrow widths, those that no longer fit). */
  entries: MenuOverflowEntry[];
  /** Further groups, listed after `entries` in turn, each set apart by a divider; an empty one leaves none. */
  moreGroups?: MenuOverflowEntry[][];
  /** Extra classes on the Popover root (e.g. pointer-events fixes). */
  className?: string;
  align?: "left" | "right";
  /** Compact trigger for dense bars (selection menu). */
  size?: "sm" | "md";
  /** What opens it instead of the three dots, on a surface whose menu is not "more" of a bar: a message field's "+", at the foot of the window. */
  trigger?: { label: string; icon: ReactNode; className?: string };
};

export function MenuOverflow({
  entries,
  moreGroups = [],
  className,
  align = "right",
  size = "md",
  trigger,
}: MenuOverflowProps) {
  const { t } = useTranslation("settings");
  const label = trigger?.label ?? t("menus.more");
  const [open, setOpen] = useState(false);
  const groups = [entries, ...moreGroups].filter((group) => group.length > 0);
  if (groups.length === 0) return null;

  const actionRow = (entry: MenuOverflowAction) => (
    <Button
      type="button"
      disabled={entry.disabled}
      aria-pressed={entry.checked}
      onClick={() => {
        setOpen(false);
        entry.run();
      }}
      variant="ghost"
      size="sm"
      className={ROW_CLASS}
    >
      <span className="text-fg-muted">{entry.icon}</span>
      <span className="min-w-0 flex-1 truncate">{entry.label}</span>
      {entry.checked && <Check size={16} aria-hidden="true" className="shrink-0" />}
    </Button>
  );

  const entryRow = (entry: MenuOverflowEntry) => {
    if (entry.row !== undefined) return entry.row;
    if (entry.accessory === undefined) return actionRow(entry);
    return (
      // The control keeps its own trigger, visible and keyboard
      // reachable; the label beside it only names it.
      <div className="flex h-8 items-center justify-between gap-2 rounded-control px-2 text-sm text-fg-muted pointer-coarse:h-11">
        <span className="flex min-w-0 items-center gap-1.5">
          {entry.icon}
          <span className="truncate">{entry.label}</span>
        </span>
        <div className="shrink-0">{entry.accessory}</div>
      </div>
    );
  };

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align={align}
      triggerLabel={label}
      triggerTooltip={label}
      triggerTooltipSide={trigger && "top"}
      triggerTooltipAlign={trigger && "start"}
      className={className}
      trigger={
        <span
          className={cn(
            "flex items-center justify-center rounded-control text-fg-muted hover:bg-fg/5 hover:text-fg",
            size === "md" ? "h-8 w-8" : cn("h-7 w-7", FINGER_SIZE),
            trigger?.className,
          )}
        >
          {trigger?.icon ?? <DotsThreeVertical size={size === "md" ? 18 : 16} weight="bold" aria-hidden="true" />}
        </span>
      }
      // Widgets open their own popover FROM this panel — it must not clip, so
      // the nested panel grows outward past the menu bounds. Scroll capping
      // only applies to plain action lists.
      panelClassName={
        groups.some((group) => group.some((entry) => entry.run === undefined))
          ? "w-56 overflow-visible p-1"
          : "max-h-[min(28rem,70dvh)] w-56 overflow-y-auto p-1"
      }
    >
      <ul className="flex flex-col">
        {groups.map((group, index) => (
          <Fragment key={group[0]!.id}>
            {group.map((entry, place) => (
              <li key={entry.id}>
                {index > 0 && place === 0 && <Divider className="-mx-1 my-1" />}
                {entryRow(entry)}
              </li>
            ))}
          </Fragment>
        ))}
      </ul>
    </Popover>
  );
}
