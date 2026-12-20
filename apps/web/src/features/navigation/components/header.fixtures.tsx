import { ArrowsClockwise } from "@phosphor-icons/react";
import { IconButton, Popover } from "@read-aware/ui";
import { menuOverflowRowClass } from "@/features/menus";
import type { HeaderViewControl } from "../lib/header-actions";

/** A stand-in for the shelf's view menu in both of its header placements: the
 *  compact icon in the cluster and the full-width row in the dots menu. */
export const shelfViewControl: HeaderViewControl = {
  inline: (
    <IconButton size="sm" label="Shelf view" icon={<ArrowsClockwise size={16} weight="regular" aria-hidden="true" />} />
  ),
  menuRow: (
    <Popover
      align="right"
      className="block"
      triggerClassName={menuOverflowRowClass}
      trigger={
        <>
          <span className="text-fg-muted">
            <ArrowsClockwise size={16} weight="regular" aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1 truncate">Shelf view</span>
        </>
      }
    >
      <p className="w-56 text-sm text-fg-muted">Layout, grouping and sort.</p>
    </Popover>
  ),
};
