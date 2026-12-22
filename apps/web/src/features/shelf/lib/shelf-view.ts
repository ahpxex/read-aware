import { localKV } from "@/platform/local-store";

export const SHELF_VIEW_KEY = "read-aware-shelf-view";
const STORAGE_KEY = SHELF_VIEW_KEY;

const LAYOUTS = ["grid", "list"] as const;
const GROUPS = ["none", "status", "author", "format"] as const;
const SORTS = ["recent", "added", "title", "author", "progress"] as const;

export type ShelfLayout = (typeof LAYOUTS)[number];
export type ShelfGroup = (typeof GROUPS)[number];
export type ShelfSort = (typeof SORTS)[number];

/** How the shelf is laid out, grouped, and ordered. Persisted, device-local. */
export type ShelfView = {
  layout: ShelfLayout;
  group: ShelfGroup;
  sort: ShelfSort;
};

// Default is a flat grid sorted by most recently opened — no section partitioning.
export const DEFAULT_SHELF_VIEW: ShelfView = {
  layout: "grid",
  group: "none",
  sort: "recent",
};

function pick<T extends string>(allowed: readonly T[], value: unknown, fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

export function getShelfView(): ShelfView {
  try {
    const raw = localKV.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SHELF_VIEW;
    const parsed = JSON.parse(raw) as Partial<Record<keyof ShelfView, unknown>>;
    return {
      layout: pick(LAYOUTS, parsed.layout, DEFAULT_SHELF_VIEW.layout),
      group: pick(GROUPS, parsed.group, DEFAULT_SHELF_VIEW.group),
      sort: pick(SORTS, parsed.sort, DEFAULT_SHELF_VIEW.sort),
    };
  } catch {
    return DEFAULT_SHELF_VIEW;
  }
}

export function saveShelfView(view: ShelfView): void {
  localKV.setItem(STORAGE_KEY, JSON.stringify(view));
}
