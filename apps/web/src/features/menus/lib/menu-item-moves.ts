/**
 * The moves an arranged item offers from its own menu in Settings →
 * Customize — the keyboard, screen reader and touch path beside dragging.
 * Each move is a drop target for `moveMenuItem`, so a move chosen from the
 * menu and a drop land through the same rule and the same write.
 */
import {
  canMoveMenuItem,
  moveMenuItem,
  resolveMenuLayouts,
  type MenuArrangement,
  type MenuCatalog,
  type MenuConfig,
  type MenuDropTarget,
  type MenuItemRef,
  type MenuSurface,
  type SurfaceLayout,
} from "../state/menu-config";

/**
 * - `earlier` / `later`: one place along the item's own zone;
 * - `toOverflow`: the end of its surface's More menu;
 * - `toBar`: the end of a bar — its own surface's (out of the More menu) or,
 *   for a page, the other surface that offers pages (primary navigation ↔
 *   shelf header).
 */
export type MenuItemMoveKind = "earlier" | "later" | "toOverflow" | "toBar";

export type MenuItemMove = {
  kind: MenuItemMoveKind;
  target: MenuDropTarget;
  /** What the move makes of the config; refused when a surface rule (the
   *  navigation's floor and cap) does not allow it right now. */
  arrangement: MenuArrangement;
};

/** Where an item sits as rendered: its zone and 1-based position in it. */
export type MenuItemPlacement = { zone: keyof SurfaceLayout; position: number; count: number };

export function menuItemPlacement(
  config: MenuConfig,
  catalog: MenuCatalog,
  item: MenuItemRef,
): MenuItemPlacement | null {
  const layout = resolveMenuLayouts(config, catalog)[item.surface];
  // The primary navigation's resolved overflow is the pages the shelf header
  // holds; nothing of its own is placed there.
  const zones: Array<keyof SurfaceLayout> = item.surface === "primaryNav" ? ["visible"] : ["visible", "overflow"];
  for (const zone of zones) {
    const index = layout[zone].indexOf(item.id);
    if (index >= 0) return { zone, position: index + 1, count: layout[zone].length };
  }
  return null;
}

/** The surface that also offers pages, for a page shown on `surface`. */
function otherPageSurface(surface: MenuSurface): MenuSurface | null {
  if (surface === "primaryNav") return "shelfHeader";
  if (surface === "shelfHeader") return "primaryNav";
  return null;
}

/**
 * The moves `item` offers, in menu order. A move with nowhere to go (the
 * first item cannot go earlier) is left out; one a surface rule refuses is
 * kept with its refusal, so the menu can show it unavailable.
 */
export function menuItemMoves(config: MenuConfig, catalog: MenuCatalog, item: MenuItemRef): MenuItemMove[] {
  const placement = menuItemPlacement(config, catalog, item);
  if (!placement) return [];
  const list = resolveMenuLayouts(config, catalog)[item.surface][placement.zone];
  const index = placement.position - 1;
  const candidates: Array<{ kind: MenuItemMoveKind; target: MenuDropTarget }> = [];
  if (index > 0) {
    candidates.push({
      kind: "earlier",
      target: { surface: item.surface, zone: placement.zone, beforeId: list[index - 1] ?? null },
    });
  }
  if (index < list.length - 1) {
    candidates.push({
      kind: "later",
      target: { surface: item.surface, zone: placement.zone, beforeId: list[index + 2] ?? null },
    });
  }
  if (placement.zone === "visible") {
    candidates.push({ kind: "toOverflow", target: { surface: item.surface, zone: "overflow", beforeId: null } });
  } else {
    candidates.push({ kind: "toBar", target: { surface: item.surface, zone: "visible", beforeId: null } });
  }
  const other = otherPageSurface(item.surface);
  if (other) candidates.push({ kind: "toBar", target: { surface: other, zone: "visible", beforeId: null } });

  return candidates.flatMap(({ kind, target }) => {
    if (!canMoveMenuItem(catalog, item, target)) return [];
    const arrangement = moveMenuItem(config, catalog, item, target);
    return arrangement ? [{ kind, target, arrangement }] : [];
  });
}
