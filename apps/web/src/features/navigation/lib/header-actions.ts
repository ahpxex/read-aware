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
