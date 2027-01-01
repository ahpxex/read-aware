import { localKV } from "@/platform/local-store";

export const SHELF_VIEW_KEY = "read-aware-shelf-view";
const STORAGE_KEY = SHELF_VIEW_KEY;

const LAYOUTS = ["grid", "list"] as const;
export const GROUPS = ["none", "status", "author", "format"] as const;
const SORTS = ["recent", "added", "title", "author", "progress"] as const;

export type ShelfLayout = (typeof LAYOUTS)[number];
/** A grouping or a layout a plugin offers, by its contribution key (`plugin:facet`). */
export type PluginShelfKey = `${string}:${string}`;
export type ShelfGroup = (typeof GROUPS)[number] | PluginShelfKey;
export type ShelfSort = (typeof SORTS)[number];

/** How the shelf is laid out, grouped, and ordered. Persisted, device-local. */
export type ShelfView = {
  /** Our own, or what a plugin shows in place of the covers. */
  layout: ShelfLayout | PluginShelfKey;
  group: ShelfGroup;
  sort: ShelfSort;
  /** What plugins say under the books, by contribution key: only what the reader chose themselves. */
  labels?: Record<string, boolean>;
};

export const isPluginShelfKey = (value: unknown): value is PluginShelfKey =>
  typeof value === "string" && /^[^:]+:[^:]+$/.test(value);

/** What the shelf itself draws for a layout: the covers, where a plugin's is not there. */
export const ownLayout = (layout: ShelfView["layout"]): ShelfLayout => (isPluginShelfKey(layout) ? "grid" : layout);

// Default is a flat grid sorted by most recently opened — no section partitioning.
export const DEFAULT_SHELF_VIEW = {
  layout: "grid",
  group: "none",
  sort: "recent",
} as const satisfies ShelfView;

function pick<T extends string>(allowed: readonly T[], value: unknown, fallback: NoInfer<T>): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

function pickLabels(value: unknown): Pick<ShelfView, "labels"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const labels = Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean");
  return labels.length ? { labels: Object.fromEntries(labels) } : {};
}

/** The view kept under a name, as far as it still says something; null when none is kept or it cannot be read. */
export function readShelfView(key: string): ShelfView | null {
  try {
    const raw = localKV.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Record<keyof ShelfView, unknown>>;
    return {
      // A plugin's layout or grouping is kept while the plugin is not running.
      layout: isPluginShelfKey(parsed.layout) ? parsed.layout : pick(LAYOUTS, parsed.layout, DEFAULT_SHELF_VIEW.layout),
      group: isPluginShelfKey(parsed.group) ? parsed.group : pick(GROUPS, parsed.group, DEFAULT_SHELF_VIEW.group),
      sort: pick(SORTS, parsed.sort, DEFAULT_SHELF_VIEW.sort),
      ...pickLabels(parsed.labels),
    };
  } catch {
    // Nothing kept that can be used: the page starts from its default view.
    return null;
  }
}

export const getShelfView = (): ShelfView => readShelfView(STORAGE_KEY) ?? DEFAULT_SHELF_VIEW;

export function saveShelfView(view: ShelfView): void {
  localKV.setItem(STORAGE_KEY, JSON.stringify(view));
}
