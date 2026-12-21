import {
  HEADER_FOOTER_ITEMS,
  HEADER_FOOTER_POSITIONS,
  HEADER_FOOTER_SHOW_POSITION,
  type HeaderFooterItem,
  type HeaderFooterPosition,
  type HeaderFooterSettings,
} from "@/domain/settings/header-footer-settings";

function cloneSlots(settings: HeaderFooterSettings): Record<HeaderFooterPosition, HeaderFooterItem[]> {
  const slots = {} as Record<HeaderFooterPosition, HeaderFooterItem[]>;
  for (const position of HEADER_FOOTER_POSITIONS) slots[position] = [...settings.slots[position]];
  return slots;
}

function removeItem(slots: Record<HeaderFooterPosition, HeaderFooterItem[]>, item: HeaderFooterItem): void {
  for (const position of HEADER_FOOTER_POSITIONS) {
    slots[position] = slots[position].filter((id) => id !== item);
  }
}

/**
 * Move an item to `target` — or out of every position when target is "hidden".
 * Inserted before `beforeItem` when it is in the target, appended otherwise.
 * Moving onto itself is a no-op.
 */
export function moveHeaderFooterItem(
  settings: HeaderFooterSettings,
  item: HeaderFooterItem,
  target: HeaderFooterPosition | "hidden",
  beforeItem: HeaderFooterItem | null,
): HeaderFooterSettings {
  if (target !== "hidden" && beforeItem === item) return settings;
  if (target !== "hidden" && beforeItem === null) {
    const list = settings.slots[target];
    if (list[list.length - 1] === item && settings.slots[target].filter((id) => id === item).length === 1) {
      return settings;
    }
  }
  const slots = cloneSlots(settings);
  removeItem(slots, item);
  if (target !== "hidden") {
    const list = slots[target];
    const index = beforeItem ? list.indexOf(beforeItem) : -1;
    if (index >= 0) list.splice(index, 0, item);
    else list.push(item);
  }
  return { ...settings, slots };
}

/** Put a hidden item back at its show position (appended). */
export function showHeaderFooterItem(settings: HeaderFooterSettings, item: HeaderFooterItem): HeaderFooterSettings {
  return moveHeaderFooterItem(settings, item, HEADER_FOOTER_SHOW_POSITION[item], null);
}

/** Remove an item from every position. */
export function hideHeaderFooterItem(settings: HeaderFooterSettings, item: HeaderFooterItem): HeaderFooterSettings {
  return moveHeaderFooterItem(settings, item, "hidden", null);
}

/** Items placed nowhere, in catalog order. */
export function hiddenHeaderFooterItems(
  settings: HeaderFooterSettings,
  available: readonly HeaderFooterItem[] = HEADER_FOOTER_ITEMS,
): HeaderFooterItem[] {
  const placed = new Set(HEADER_FOOTER_POSITIONS.flatMap((position) => settings.slots[position]));
  return available.filter((item) => !placed.has(item));
}

/** A zone of the editor: one of the six positions, or the "Not shown" tray. */
export type HeaderFooterZone = HeaderFooterPosition | "hidden";

/** Where an item sits as the editor shows it: its zone and 1-based place in it. */
export type HeaderFooterPlacement = { zone: HeaderFooterZone; position: number; count: number };

/** The items a zone shows, in order, among the `available` ones. */
function zoneItems(
  settings: HeaderFooterSettings,
  zone: HeaderFooterZone,
  available: readonly HeaderFooterItem[],
): HeaderFooterItem[] {
  if (zone === "hidden") return hiddenHeaderFooterItems(settings, available);
  return settings.slots[zone].filter((item) => available.includes(item));
}

export function headerFooterPlacement(
  settings: HeaderFooterSettings,
  item: HeaderFooterItem,
  available: readonly HeaderFooterItem[] = HEADER_FOOTER_ITEMS,
): HeaderFooterPlacement | null {
  for (const zone of [...HEADER_FOOTER_POSITIONS, "hidden"] as const) {
    const items = zoneItems(settings, zone, available);
    const index = items.indexOf(item);
    if (index >= 0) return { zone, position: index + 1, count: items.length };
  }
  return null;
}

/**
 * A move an item offers from its own menu, the keyboard and screen reader
 * path beside dragging: one place along its position (`earlier`/`later`), or
 * to the end of another position. Hiding and showing stay the chip's own
 * button. `next` is what `moveHeaderFooterItem` — the drag's rule — makes of it.
 */
export type HeaderFooterMove = {
  kind: "earlier" | "later" | "toPosition";
  target: HeaderFooterPosition;
  next: HeaderFooterSettings;
};

/** The moves `item` offers, in menu order: along its position first, then
 *  every other position in page order. */
export function headerFooterItemMoves(
  settings: HeaderFooterSettings,
  item: HeaderFooterItem,
  available: readonly HeaderFooterItem[] = HEADER_FOOTER_ITEMS,
): HeaderFooterMove[] {
  const placement = headerFooterPlacement(settings, item, available);
  if (!placement) return [];
  const moves: HeaderFooterMove[] = [];
  const { zone } = placement;
  if (zone !== "hidden") {
    const items = zoneItems(settings, zone, available);
    const index = placement.position - 1;
    if (index > 0) {
      const next = moveHeaderFooterItem(settings, item, zone, items[index - 1] ?? null);
      moves.push({ kind: "earlier", target: zone, next });
    }
    if (index < items.length - 1) {
      const next = moveHeaderFooterItem(settings, item, zone, items[index + 2] ?? null);
      moves.push({ kind: "later", target: zone, next });
    }
  }
  for (const position of HEADER_FOOTER_POSITIONS) {
    if (position === zone) continue;
    moves.push({ kind: "toPosition", target: position, next: moveHeaderFooterItem(settings, item, position, null) });
  }
  return moves;
}
