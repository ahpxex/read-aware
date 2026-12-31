import { localKV } from "@/platform/local-store";

export const SHELF_VIEW_KEY = "read-aware-shelf-view";
const STORAGE_KEY = SHELF_VIEW_KEY;

const LAYOUTS = ["grid", "list"] as const;
export const GROUPS = ["none", "status", "author", "format"] as const;
const SORTS = ["recent", "added", "title", "author", "progress"] as const;

export type ShelfLayout = (typeof LAYOUTS)[number];
/** A grouping a plugin offers, by its contribution key (`plugin:facet`). */
export type ShelfFacetGroup = `${string}:${string}`;
export type ShelfGroup = (typeof GROUPS)[number] | ShelfFacetGroup;
export type ShelfSort = (typeof SORTS)[number];

/** How the shelf is laid out, grouped, and ordered. Persisted, device-local. */
export type ShelfView = {
  layout: ShelfLayout;
  group: ShelfGroup;
  sort: ShelfSort;
  /** What plugins say under the books, by contribution key: only what the reader chose themselves. */
  labels?: Record<string, boolean>;
};

export const isShelfFacetGroup = (group: unknown): group is ShelfFacetGroup =>
  typeof group === "string" && /^[^:]+:[^:]+$/.test(group);

// Default is a flat grid sorted by most recently opened — no section partitioning.
export const DEFAULT_SHELF_VIEW: ShelfView = {
  layout: "grid",
  group: "none",
  sort: "recent",
};

function pick<T extends string>(allowed: readonly T[], value: unknown, fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

function pickLabels(value: unknown): Pick<ShelfView, "labels"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const labels = Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean");
  return labels.length ? { labels: Object.fromEntries(labels) } : {};
}

export function getShelfView(): ShelfView {
  try {
    const raw = localKV.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SHELF_VIEW;
    const parsed = JSON.parse(raw) as Partial<Record<keyof ShelfView, unknown>>;
    return {
      layout: pick(LAYOUTS, parsed.layout, DEFAULT_SHELF_VIEW.layout),
      // A plugin's grouping is kept while the plugin is not running.
      group: isShelfFacetGroup(parsed.group) ? parsed.group : pick(GROUPS, parsed.group, DEFAULT_SHELF_VIEW.group),
      sort: pick(SORTS, parsed.sort, DEFAULT_SHELF_VIEW.sort),
      ...pickLabels(parsed.labels),
    };
  } catch {
    return DEFAULT_SHELF_VIEW;
  }
}

export function saveShelfView(view: ShelfView): void {
  localKV.setItem(STORAGE_KEY, JSON.stringify(view));
}
