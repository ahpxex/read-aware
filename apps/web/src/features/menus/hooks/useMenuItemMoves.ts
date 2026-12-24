import { useState } from "react";
import { useAtom } from "jotai";
import { useTranslation } from "@/i18n";
import { menuItemMoves, menuItemPlacement, type MenuItemMove } from "../lib/menu-item-moves";
import {
  menuConfigAtom,
  moveMenuItem,
  type MenuArrangement,
  type MenuDropTarget,
  type MenuSurface,
  type SurfaceLayout,
} from "../state/menu-config";
import { menuMoveFocusAtom } from "../state/menu-editor";
import { useMenuCatalog } from "./useMenuLayouts";
import { useMenuSurfaces } from "./useMenuSurfaces";
import { useMovedItemFocus } from "./useMovedItemFocus";

/** One entry of an item's move menu. */
export type MenuItemMoveAction = { label: string; disabled: boolean; onClick: () => void };

/**
 * The keyboard, screen reader and touch path of one surface's editor: each
 * item's menu of moves (`menuItemMoves`), applied through the same config
 * write as a drop — so a refused save puts it back the same way — with focus
 * kept on the moved item and its new place announced.
 */
export function useMenuItemMoves(surface: MenuSurface) {
  const { t } = useTranslation("settings");
  const [config, setConfig] = useAtom(menuConfigAtom);
  const catalog = useMenuCatalog();
  const [focusRequest, setFocusRequest] = useAtom(menuMoveFocusAtom);
  const [announcement, setAnnouncement] = useState("");
  const triggerRef = useMovedItemFocus(focusRequest?.surface === surface ? focusRequest.id : null, () =>
    setFocusRequest(null),
  );

  const { surfaceName } = useMenuSurfaces();
  /** A zone's name, as its list is labelled. */
  const zoneName = (target: MenuSurface, zone: keyof SurfaceLayout) =>
    zone === "overflow" ? t("menus.zones.overflow", { surface: surfaceName(target) }) : surfaceName(target);

  const moveLabel = (move: MenuItemMove) => {
    // A bar runs left to right; the More menu top to bottom.
    const across = move.target.zone === "visible";
    switch (move.kind) {
      case "earlier":
        return t(across ? "menus.move.left" : "menus.move.up");
      case "later":
        return t(across ? "menus.move.right" : "menus.move.down");
      case "toOverflow":
        return t("menus.move.toOverflow");
      case "toBar":
        return t("menus.move.toBar", { surface: surfaceName(move.target.surface) });
    }
  };

  function run(item: { id: string; label: string }, move: { target: MenuDropTarget; arrangement: MenuArrangement }) {
    if (!move.arrangement.ok) return;
    const next = move.arrangement.config;
    setConfig(next);
    const moved = { surface: move.target.surface, id: item.id };
    setFocusRequest(moved);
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
