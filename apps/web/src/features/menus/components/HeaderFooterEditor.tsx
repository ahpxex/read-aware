/**
 * Drag-to-arrange editor for the reader header/footer strips: a miniature
 * page — header band, faint text lines, footer band — whose six positions
 * accept chips dragged from any other position or from the "Not shown" tray.
 * Pointer-event drag works on touch where HTML5 DnD does not. Each chip is
 * also a button whose menu moves it (one place along its position, or to any
 * other position), beside a hide/show button: the tap, keyboard and screen
 * reader path, keeping focus on the chip and announcing where it went
 * (`useHeaderFooterMoves`).
 */
import { useAtom, useAtomValue } from "jotai";
import { useRef } from "react";
import { useTranslation } from "@/i18n";
import { Button, DropdownMenu, IconButton, Plate, SettingsGroup, SettingsRow, Toggle } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { BatteryHigh, Book, BookOpenText, Clock, EyeSlash, Files, Percent, Plus } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import {
  defaultHeaderFooterSettings,
  HEADER_FOOTER_ITEMS,
  type HeaderFooterItem,
  type HeaderFooterPosition,
} from "@/domain/settings/header-footer-settings";
import { isMobileOS } from "@/platform/environment";
import { headerFooterSettingsAtom } from "@/state/ui";
import {
  hideHeaderFooterItem,
  hiddenHeaderFooterItems,
  moveHeaderFooterItem,
  showHeaderFooterItem,
} from "../lib/header-footer-arrangement";
import { useHeaderFooterDrag, type HfDragTarget } from "../hooks/useHeaderFooterDrag";
import { useHeaderFooterMoves } from "../hooks/useHeaderFooterMoves";

const ITEM_ICONS: Record<HeaderFooterItem, ReactNode> = {
  chapter: <BookOpenText size={13} aria-hidden="true" />,
  bookTitle: <Book size={13} aria-hidden="true" />,
  progress: <Percent size={13} aria-hidden="true" />,
  pages: <Files size={13} aria-hidden="true" />,
  time: <Clock size={13} aria-hidden="true" />,
  battery: <BatteryHigh size={13} aria-hidden="true" />,
};

/** Beside the page's title, once the strips are arranged otherwise than at first. */
export function HeaderFooterReset() {
  const { t } = useTranslation("settings");
  const [settings, setSettings] = useAtom(headerFooterSettingsAtom);
  if (!settings.enabled || JSON.stringify(settings.slots) === JSON.stringify(defaultSlots)) return null;
  return (
    <Button size="xs" variant="outline" onClick={() => setSettings({ ...settings, slots: { ...defaultSlots } })}>
      {t("menus.reset")}
    </Button>
  );
}

/** What the strips show, for the row that opens their page. */
export function HeaderFooterSummary() {
  const { t } = useTranslation("settings");
  const { enabled, slots } = useAtomValue(headerFooterSettingsAtom);
  const batteryOffered = isMobileOS();
  const shown = Object.values(slots)
    .flat()
    .filter((item) => item !== "battery" || batteryOffered);
  return enabled && shown.length > 0
    ? shown.map((item) => t(`menus.headerFooter.items.${item}`)).join(t("menus.headerFooter.separator"))
    : t("menus.headerFooter.off");
}

/** The strips' switch and, on a miniature page, what stands where in them. */
export function HeaderFooterEditor() {
  const { t } = useTranslation("settings");
  const rootRef = useRef<HTMLDivElement>(null);
  const [settings, setSettings] = useAtom(headerFooterSettingsAtom);
  const batteryOffered = isMobileOS();
  const available = HEADER_FOOTER_ITEMS.filter((item) => item !== "battery" || batteryOffered);
  const hidden = hiddenHeaderFooterItems(settings, available);
  const { moveActions, arrange, triggerRef, announcement } = useHeaderFooterMoves(available);
  const { draggingItem, ghost, dropTarget } = useHeaderFooterDrag(rootRef, (item, target) =>
    setSettings(moveHeaderFooterItem(settings, item, target.zone, target.beforeItem)),
  );
  const disabled = !settings.enabled;

  const zoneHighlighted = (zone: HfDragTarget["zone"]) => draggingItem !== null && dropTarget?.zone === zone;

  const chip = (item: HeaderFooterItem, shown: boolean) => (
    <span
      key={item}
      data-hf-item={item}
      role="listitem"
      className={cn(
        "inline-flex min-w-0 max-w-full cursor-grab select-none items-center gap-1 rounded-control border border-border-strong bg-plate px-1.5 py-0.5 font-sans text-caption text-fg pointer-coarse:py-2.5",
        "[touch-action:none]",
        draggingItem === item && "opacity-40",
        disabled && "cursor-default",
      )}
    >
      <DropdownMenu
        trigger={
          <>
            <span className="shrink-0 text-fg-muted">{ITEM_ICONS[item]}</span>
            <span className="min-w-0 truncate">{t(`menus.headerFooter.items.${item}`)}</span>
          </>
        }
        triggerRef={triggerRef(item)}
        triggerClassName="min-w-0 max-w-full cursor-grab items-center gap-1 rounded-mark focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg disabled:cursor-default"
        className="min-w-0"
        disabled={disabled}
        items={moveActions(item)}
      />
      <IconButton
        size="sm"
        icon={shown ? <EyeSlash size={12} aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}
        label={t(shown ? "menus.headerFooter.hideItem" : "menus.headerFooter.showItem", {
          item: t(`menus.headerFooter.items.${item}`),
        })}
        disabled={disabled}
        onClick={() =>
          arrange(item, shown ? hideHeaderFooterItem(settings, item) : showHeaderFooterItem(settings, item))
        }
        className="-my-0.5 -mr-1 h-5 w-5 shrink-0 pointer-coarse:ml-2 pointer-coarse:mr-0.5"
      />
    </span>
  );

  const dropZone = (position: HeaderFooterPosition, align: "start" | "center" | "end") => (
    <div
      data-hf-zone={position}
      role="list"
      aria-label={t(`menus.headerFooter.positions.${position}`)}
      className={cn(
        "flex min-h-7 flex-1 flex-wrap items-center gap-1 rounded-control px-1 py-0.5",
        // Thirds of a phone's width cut the names short: there a position is as
        // wide as the longest name it holds, one to a line, and the empty ones
        // share what is left.
        "max-sm:flex-col max-sm:flex-nowrap max-sm:justify-center",
        settings.slots[position].length > 0 ? "min-w-0 max-sm:basis-auto" : "min-w-8",
        align === "start" && "max-sm:items-start",
        align === "center" && "justify-center",
        align === "end" && "justify-end max-sm:items-end",
        settings.slots[position].length === 0 && "border border-dashed border-border",
        zoneHighlighted(position) && "bg-fg/5",
      )}
    >
      {settings.slots[position].filter((item) => available.includes(item)).map((item) => chip(item, true))}
    </div>
  );

  return (
    <>
      <SettingsGroup>
        <SettingsRow
          title={t("menus.headerFooter.enabled.title")}
          control={
            <Toggle
              aria-label={t("menus.headerFooter.enabled.title")}
              checked={settings.enabled}
              onChange={(enabled) => setSettings({ ...settings, enabled })}
            />
          }
        />
      </SettingsGroup>
      <SettingsGroup title={t("menus.headerFooter.placement")}>
        <Plate.Block>
          <div
            ref={rootRef}
            aria-disabled={disabled}
            className={cn("flex flex-col gap-3", disabled && "pointer-events-none opacity-45")}
          >
            {/* Miniature page: header band, body, footer band. */}
            <div className="rounded-control border border-border-strong bg-paper p-1.5">
              <div className="flex gap-1">
                {dropZone("header-left", "start")}
                {dropZone("header-center", "center")}
                {dropZone("header-right", "end")}
              </div>
              <div aria-hidden="true" className="flex flex-col gap-1.5 px-2 py-3">
                <div className="h-1.5 w-full rounded-mark bg-fg/10" />
                <div className="h-1.5 w-11/12 rounded-mark bg-fg/10" />
                <div className="h-1.5 w-full rounded-mark bg-fg/10" />
                <div className="h-1.5 w-4/5 rounded-mark bg-fg/10" />
              </div>
              <div className="flex gap-1">
                {dropZone("footer-left", "start")}
                {dropZone("footer-center", "center")}
                {dropZone("footer-right", "end")}
              </div>
            </div>

            <div>
              <p aria-hidden="true" className="mb-1.5 font-sans text-caption text-fg-subtle">
                {t("menus.headerFooter.notShown")}
              </p>
              <div
                data-hf-zone="hidden"
                role="list"
                aria-label={t("menus.headerFooter.notShown")}
                className={cn(
                  "-mx-1 flex min-h-8 flex-wrap items-center gap-1.5 rounded-control px-1",
                  zoneHighlighted("hidden") && "bg-fg/5",
                )}
              >
                {hidden.length === 0 ? (
                  // To a screen reader an empty list reads as such.
                  <span aria-hidden="true" className="font-sans text-label text-fg-subtle">
                    {t("menus.nothingHidden")}
                  </span>
                ) : (
                  hidden.map((item) => chip(item, false))
                )}
              </div>
            </div>
          </div>
        </Plate.Block>
      </SettingsGroup>

      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>

      {/* Drag ghost following the pointer. */}
      {ghost && (
        <span
          aria-hidden="true"
          className="pointer-events-none fixed z-[90] inline-flex -translate-x-1/2 -translate-y-1/2 items-center gap-1 rounded-control border border-border bg-[var(--ra-main-surface-color)] px-1.5 py-0.5 font-sans text-caption text-fg shadow-md"
          style={{ left: ghost.x, top: ghost.y }}
        >
          <span className="text-fg-muted">{ITEM_ICONS[ghost.item]}</span>
          <span className="max-w-24 truncate">{t(`menus.headerFooter.items.${ghost.item}`)}</span>
        </span>
      )}
    </>
  );
}

const defaultSlots = defaultHeaderFooterSettings().slots;
