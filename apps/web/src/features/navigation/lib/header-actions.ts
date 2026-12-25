import type { ReactElement, ReactNode } from "react";
import type { MenuOverflowEntry } from "@/features/menus/components/MenuOverflow";

/**
 * One atomized contextual header action: the inline icon plus its dots-menu
 * fallback. Surfaces hand AppHeader a LIST of these (never an opaque node),
 * so a narrowing window can collapse contextual actions one by one — the
 * primary navigation is canonical and never yields width to them.
 */
export type HeaderActionEntry = {
  id: string;
  /** Inline rendering: an icon button or a popover trigger. */
  inline: ReactNode;
  /** Rendering when collapsed into the dots overflow menu. */
  overflow: MenuOverflowEntry;
};

/**
 * A page's own search, which a phone's header search opens in place of the
 * app's. Its field stands where the page's title does (`PageTitle`).
 */
export type HeaderPageSearch = {
  label: string;
  open: boolean;
  onOpen: () => void;
  /** Puts it away, and its query with it. */
  onClose: () => void;
};

/** What an item of the shelf header is about; the dots menu lists each kind together. */
export type ShelfHeaderKind = "library" | "page" | "settings";

export type ShelfHeaderEntry = HeaderActionEntry & { kind: ShelfHeaderKind };

/**
 * The dots menu's groups: what the page itself offers first, then what works
 * on the library, then the other pages, and Settings last. Within a group the
 * reader's own order holds, but for the two imports, which stay together.
 * `commands` (the shelf's "Select books" and "Manage tags") close the
 * library's group.
 */
export function headerMenuGroups({
  own,
  shelf,
  pages,
  commands,
}: {
  /** The page's own actions that show no icon. */
  own: MenuOverflowEntry[];
  /** The shelf header's items that show no icon, in the reader's order. */
  shelf: ShelfHeaderEntry[];
  /** Primary destinations the navigation has no room for. */
  pages: MenuOverflowEntry[];
  commands: MenuOverflowEntry[];
}): MenuOverflowEntry[][] {
  const of = (kind: ShelfHeaderKind) =>
    importsTogether(shelf.filter((entry) => entry.kind === kind)).map((entry) => entry.overflow);
  return [own, [...of("library"), ...commands], [...pages, ...of("page")], of("settings")];
}

/**
 * "Import folder" right after "Import". A phone lists the items that have an
 * icon on a desktop before the ones that do not, which parts the two.
 */
function importsTogether(entries: ShelfHeaderEntry[]): ShelfHeaderEntry[] {
  const folder = entries.find(({ id }) => id === "core:importFolder");
  if (!folder || !entries.some(({ id }) => id === "core:import")) return entries;
  return entries.flatMap((entry) => {
    if (entry === folder) return [];
    return entry.id === "core:import" ? [entry, folder] : [entry];
  });
}

/**
 * A surface's view control (the shelf's view menu) in both places it can sit:
 * a compact trigger in the header cluster, or a full-width row in the dots
 * menu (a `row` entry) whose trigger looks like the plain rows around it (see
 * `menuOverflowRowClass`). A popover cannot restyle its own trigger from the
 * outside, so the surface renders each placement.
 */
export type HeaderViewControl = {
  inline: ReactNode;
  menuRow: ReactElement;
};
