import { DotsThreeVertical } from "@phosphor-icons/react";
import { cn } from "@read-aware/ui/cn";
import { useArrangedItems } from "../hooks/useArrangedItems";
import { useMenuCatalog, useMenuLayouts } from "../hooks/useMenuLayouts";
import { usePrimaryNavPlacement } from "../hooks/usePrimaryNavPlacement";
import type { MenuSurface } from "../state/menu-config";

/** Covers on the shelf under the bars, no two alike. */
const COVERS = ["bg-fg/30", "bg-fg/14", "bg-fg/20", "bg-fg/40", "bg-fg/14", "bg-fg/24", "bg-fg/34", "bg-fg/14"];
const BAR =
  "flex min-w-0 items-center rounded-control px-2 py-1 transition-colors hover:bg-fg/5 focus-visible:outline-none";

/**
 * The top of the app, small, with the bars as they are arranged now; pressing
 * one opens it. The rows below say and do the same by name, so to a keyboard
 * and a screen reader this is a picture.
 */
export function ShelfBarsPicture({ onOpen }: { onOpen: (surface: MenuSurface) => void }) {
  const catalog = useMenuCatalog();
  const layouts = useMenuLayouts();
  const pages = useArrangedItems("primaryNav", catalog.known.primaryNav);
  const actions = useArrangedItems("shelfHeader", catalog.known.shelfHeader);
  const atBottom = usePrimaryNavPlacement() === "bottom";
  const navigation = (
    // oxlint-disable-next-line react/forbid-elements -- a bar inside a picture, not a control of the page
    <button type="button" tabIndex={-1} className={cn(BAR, "gap-2")} onClick={() => onOpen("primaryNav")}>
      {layouts.primaryNav.visible.flatMap((id, index) => {
        const page = pages.get(id);
        if (!page) return [];
        return [
          index > 0 && (
            <span key={`${id}-slash`} className="text-fg-subtle/50">
              /
            </span>
          ),
          <span key={id} className={cn("truncate", index === 0 && "text-fg")}>
            {page.label}
          </span>,
        ];
      })}
    </button>
  );
  return (
    <div
      aria-hidden="true"
      className="flex h-29.5 flex-col overflow-hidden rounded-control border border-border-strong bg-plate font-sans text-caption text-fg-subtle"
    >
      <div className="grid h-9.5 shrink-0 grid-cols-[1fr_auto_1fr] items-center px-2">
        <span />
        {atBottom ? <span /> : navigation}
        {/* oxlint-disable-next-line react/forbid-elements -- a bar inside a picture, not a control of the page */}
        <button
          type="button"
          tabIndex={-1}
          className={cn(BAR, "gap-2.25 justify-self-end [&_svg]:size-3.25")}
          onClick={() => onOpen("shelfHeader")}
        >
          {layouts.shelfHeader.visible.map((id) => (
            <span key={id}>{actions.get(id)?.icon}</span>
          ))}
          {layouts.shelfHeader.overflow.length > 0 && <DotsThreeVertical weight="bold" />}
        </button>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-8 gap-3.5 px-5 pt-2.5 max-sm:grid-cols-5">
        {COVERS.map((ink, index) => (
          <span key={index} className={cn("h-22 rounded-fine", ink, index > 4 && "max-sm:hidden")} />
        ))}
      </div>
      {atBottom && (
        <div className="flex h-9.5 shrink-0 items-center justify-center border-t border-border">{navigation}</div>
      )}
    </div>
  );
}
