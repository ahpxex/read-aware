/**
 * Arranges one surface: what stands in the bar on one plate, what waits in the
 * More menu on another, each item a chip with the name and the icon it has
 * live. Chips are dragged along a plate and between the two.
 *
 * Each chip is also a button named for its item, in a list named for its zone,
 * whose menu holds its moves (one place along, to the More menu or back to the
 * bar, a page to the other surface that offers pages): the keyboard, screen
 * reader and touch path. Focus stays on the moved item and its new place is
 * announced (`useMenuItemMoves`).
 *
 * Destinations (pages) are shared by the primary navigation and the shelf
 * header and live in one of them. The primary navigation therefore has no
 * hidden zone: its second plate is the pages it does not hold, each a button
 * that adds it, and dragging a page there places it in the shelf header. Every
 * drop and every move goes through `moveMenuItem`, the rule the live header
 * and the settings tool share.
 */
import { Plus } from "@phosphor-icons/react";
import { useId, useState, type DragEvent, type ReactNode } from "react";
import { useAtom } from "jotai";
import { Button, buttonClassName, DropdownMenu, Plate, SettingsGroup } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import { useArrangedItems, type ArrangedItem } from "../hooks/useArrangedItems";
import { useMenuCatalog } from "../hooks/useMenuLayouts";
import { useMenuItemMoves } from "../hooks/useMenuItemMoves";
import {
  canMoveMenuItem,
  isComposerSurface,
  menuConfigAtom,
  moveMenuItem,
  resolveMenuLayouts,
  type MenuDropTarget,
  type MenuItemRef,
  type MenuSurface,
  type SurfaceLayout,
} from "../state/menu-config";

const CHIP = buttonClassName({
  variant: "outline",
  size: "xs",
  className: "h-7.5 max-w-full font-normal pointer-coarse:h-11",
});

export function MenuSurfaceEditor({ surface }: { surface: MenuSurface }) {
  const { t } = useTranslation("settings");
  const [config, setConfig] = useAtom(menuConfigAtom);
  const catalog = useMenuCatalog();
  const [drag, setDrag] = useState<MenuItemRef | null>(null);
  const { moveActions, addAction, triggerRef, announcement, zoneName } = useMenuItemMoves(surface);
  const captionIds = useId();
  const layout: SurfaceLayout = resolveMenuLayouts(config, catalog)[surface];
  const itemById = useArrangedItems(surface, catalog.known[surface]);
  const itemsOf = (zone: keyof SurfaceLayout) => layout[zone].flatMap((id) => itemById.get(id) ?? []);
  // The primary navigation's resolved overflow is the pages the shelf header holds.
  const holdsPages = surface === "primaryNav";
  const addable = holdsPages ? itemsOf("overflow") : [];
  const full = addable.some((item) => addAction(item).disabled);

  /** Drop-target props: only a droppable drag claims the event, so the
   *  browser shows "no drop" over a place the item cannot go. */
  const dropTarget = (target: MenuDropTarget) => ({
    onDragOver: (event: DragEvent) => {
      if (drag && canMoveMenuItem(catalog, drag, target)) event.preventDefault();
    },
    onDrop: (event: DragEvent) => {
      if (!drag || !canMoveMenuItem(catalog, drag, target)) return;
      event.preventDefault();
      event.stopPropagation();
      // A move that would break a surface rule is a no-op.
      const arrangement = drag.id === target.beforeId ? null : moveMenuItem(config, catalog, drag, target);
      if (arrangement?.ok) setConfig(arrangement.config);
      setDrag(null);
    },
  });

  /** The chip as the drag source; its list item is the drop target. */
  const dragSource = (item: MenuItemRef) => ({
    draggable: true,
    onDragStart: (event: DragEvent) => {
      setDrag(item);
      // WebKit refuses to start a drag without payload data.
      event.dataTransfer?.setData("text/plain", item.id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    },
    onDragEnd: () => setDrag(null),
  });

  const chip = (item: ArrangedItem, zone: keyof SurfaceLayout) => {
    // The button is named for the item; the plugin or app it comes from describes it.
    const captionId = item.caption ? `${captionIds}-${item.id}` : undefined;
    return (
      <div
        role="listitem"
        key={item.id}
        {...dropTarget({ surface, zone, beforeId: item.id })}
        className="flex min-w-0 max-w-full"
      >
        <DropdownMenu
          trigger={
            <>
              {!holdsPages && <span className="flex shrink-0 text-fg-muted">{item.icon}</span>}
              <span className="min-w-0 truncate">{item.label}</span>
              {captionId && (
                <span id={captionId} hidden>
                  {item.caption}
                </span>
              )}
            </>
          }
          triggerLabel={item.label}
          triggerTooltip={item.caption}
          triggerRef={triggerRef(item.id)}
          triggerProps={{ ...dragSource({ surface, id: item.id }), "aria-describedby": captionId }}
          triggerClassName={cn(CHIP, "cursor-grab select-none", drag?.id === item.id && "opacity-40")}
          className="flex min-w-0 max-w-full"
          items={moveActions(item)}
        />
      </div>
    );
  };

  const zone = (title: string, name: string, target: MenuDropTarget, chips: ReactNode[]) => (
    <SettingsGroup title={title}>
      <Plate.Block>
        <div
          role="list"
          aria-label={name}
          {...dropTarget(target)}
          className="flex min-h-7.5 flex-wrap items-center gap-2 pointer-coarse:gap-2.5"
        >
          {chips.length > 0 ? (
            chips
          ) : (
            // To a screen reader an empty list reads as such.
            <span aria-hidden="true" className="font-sans text-label text-fg-subtle">
              {t(target.zone === "visible" ? "menus.nothingShown" : "menus.nothingHidden")}
            </span>
          )}
        </div>
      </Plate.Block>
    </SettingsGroup>
  );

  return (
    <>
      {zone(
        t("menus.zones.visible"),
        zoneName(surface, "visible"),
        { surface, zone: "visible", beforeId: null },
        itemsOf("visible").map((item) => chip(item, "visible")),
      )}
      {!holdsPages &&
        zone(
          t(isComposerSurface(surface) ? "menus.zones.tuckedPlus" : "menus.zones.tucked"),
          zoneName(surface, "overflow"),
          { surface, zone: "overflow", beforeId: null },
          itemsOf("overflow").map((item) => chip(item, "overflow")),
        )}
      {holdsPages &&
        addable.length > 0 &&
        zone(
          t(full ? "menus.addPage.full" : "menus.addPage.label"),
          t(full ? "menus.addPage.full" : "menus.addPage.label"),
          { surface: "shelfHeader", zone: "visible", beforeId: null },
          addable.map((item) => (
            <div role="listitem" key={item.id} className="flex min-w-0 max-w-full">
              <Button
                variant="outline"
                size="xs"
                className={cn("h-7.5 font-normal pointer-coarse:h-11", drag?.id === item.id && "opacity-40")}
                aria-label={t("menus.addPage.add", { page: item.label })}
                {...dragSource({ surface: "shelfHeader", id: item.id })}
                {...addAction(item)}
              >
                <Plus size={13} aria-hidden="true" className="text-fg-muted" />
                {item.label}
              </Button>
            </div>
          )),
        )}
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </>
  );
}
