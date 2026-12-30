import { useState } from "react";
import { useAtom } from "jotai";
import { useTranslation } from "@/i18n";
import { menuItemMoves, menuItemPlacement, type MenuItemMove } from "../lib/menu-item-moves";
import {
  isComposerSurface,
  menuConfigAtom,
  moveMenuItem,
  resolveMenuLayouts,
  type MenuArrangement,
  type MenuDropTarget,
  type MenuSurface,
  type SurfaceLayout,
} from "../state/menu-config";
import { useMenuCatalog } from "./useMenuLayouts";
import { useMenuSurfaces } from "./useMenuSurfaces";
import { useMovedItemFocus } from "./useMovedItemFocus";

/** One entry of an item's move menu. */
export type MenuItemMoveAction = { label: string; disabled: boolean; onClick: () => void };

/**
 * The keyboard, screen reader and touch path of one surface's editor: each
 * item's menu of moves (`menuItemMoves`), applied through the same config
 * write as a drop — so a refused save puts it back the same way — with focus
 * kept on the moved item (or on the one that took its place, when it left for
 * another surface) and its new place announced.
 */
export function useMenuItemMoves(surface: MenuSurface) {
  const { t } = useTranslation("settings");
  const [config, setConfig] = useAtom(menuConfigAtom);
  const catalog = useMenuCatalog();
  const [focusRequest, setFocusRequest] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const triggerRef = useMovedItemFocus(focusRequest, () => setFocusRequest(null));

  const { surfaceName } = useMenuSurfaces();
  /** A zone's name, as its list is labelled. */
  const zoneName = (target: MenuSurface, zone: keyof SurfaceLayout) =>
    zone === "overflow"
      ? t(isComposerSurface(target) ? "menus.zones.overflowPlus" : "menus.zones.overflow", {
          surface: surfaceName(target),
        })
      : surfaceName(target);

  const moveLabel = (move: MenuItemMove) => {
    switch (move.kind) {
      case "earlier":
        return t("menus.move.left");
      case "later":
        return t("menus.move.right");
      case "toOverflow":
        return t(isComposerSurface(surface) ? "menus.move.toPlus" : "menus.move.toOverflow");
      case "toBar":
        return t("menus.move.toBar", { surface: surfaceName(move.target.surface) });
    }
  };

  function run(item: { id: string; label: string }, move: { target: MenuDropTarget; arrangement: MenuArrangement }) {
    if (!move.arrangement.ok) return;
    const next = move.arrangement.config;
    setConfig(next);
    const moved = { surface: move.target.surface, id: item.id };
    // A page that went to the other surface is on that surface's own page: the
    // one that took its place here gets the focus instead.
    if (moved.surface === surface) setFocusRequest(item.id);
    else {
      const left = resolveMenuLayouts(config, catalog)[surface];
      const zone = left.visible.includes(item.id) ? "visible" : "overflow";
      const rest = resolveMenuLayouts(next, catalog)[surface][zone];
      setFocusRequest(rest[Math.min(left[zone].indexOf(item.id), rest.length - 1)] ?? null);
    }
    const placement = menuItemPlacement(next, catalog, moved);
    if (!placement) return;
    setAnnouncement(
      t("menus.move.moved", {
        item: item.label,
        zone: zoneName(moved.surface, placement.zone),
        position: placement.position,
        total: placement.count,
      }),
    );
  }

  /** The menu entries for one item; a move a surface rule refuses is shown unavailable. */
  const moveActions = (item: { id: string; label: string }): MenuItemMoveAction[] =>
    menuItemMoves(config, catalog, { surface, id: item.id }).map((move) => ({
      label: moveLabel(move),
      disabled: !move.arrangement.ok,
      onClick: () => run(item, move),
    }));

  /** Brings a page that is elsewhere to the end of this surface's bar. */
  const addAction = (item: { id: string; label: string }): Omit<MenuItemMoveAction, "label"> => {
    const target: MenuDropTarget = { surface, zone: "visible", beforeId: null };
    const arrangement = moveMenuItem(config, catalog, { surface: "shelfHeader", id: item.id }, target);
    return {
      disabled: !arrangement?.ok,
      onClick: () => arrangement && run(item, { target, arrangement }),
    };
  };

  return { moveActions, addAction, triggerRef, announcement, zoneName };
}
