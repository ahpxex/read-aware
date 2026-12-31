import type { MouseEvent, ReactNode } from "react";
import { IconButton, Tooltip } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { FINGER_SIZE, MenuOverflow, type MenuOverflowEntry } from "@/features/menus";
import { useActionBarCapacity } from "../hooks/useActionBarCapacity";
import { useAnchoredMenuPosition } from "../hooks/useAnchoredMenuPosition";
import { type BarAction, isPluginAction } from "../lib/bar-action";
import type { SelectionOverlayRect } from "../lib/selection-text";
import { SelectionGlance, type SelectionGlanceSource } from "./SelectionGlance";

/** Hairline divider separating action groups within the bar. */
function BarDivider() {
  return <span aria-hidden="true" className="mx-0.5 h-5 w-px shrink-0 bg-border" />;
}

function BarButton({ action }: { action: BarAction }) {
  return (
    <Tooltip content={action.tooltip ?? action.label} side="top">
      <IconButton
        label={action.label}
        size="sm"
        disabled={action.disabled}
        aria-pressed={action.checked}
        onClick={action.run}
        className={cn(
          // Quiet, monochrome ghost button, as on the design system's menu surfaces.
          "rounded-control text-fg-muted hover:bg-fg/5 hover:text-fg",
          FINGER_SIZE,
          action.done && "bg-fill-strong text-fg",
        )}
        icon={action.renderIcon(14)}
      />
    </Tooltip>
  );
}

const overflowEntry = (action: BarAction): MenuOverflowEntry => ({
  id: action.id,
  label: action.rowLabel ?? action.label,
  icon: action.renderIcon(15),
  run: action.run,
  disabled: action.disabled,
  checked: action.checked,
});

/** A press on the bar must not end a selection in the same document. */
const keepSelection = (event: MouseEvent) => event.preventDefault();

/**
 * The bar floating over the words it acts on, in an overlay covering the
 * surface it may use (`useAnchoredMenuPosition` measures both). It is one row:
 * the actions that do not fit go behind "more", ahead of those the user keeps
 * there. The first plugin action stands behind a divider.
 */
export function ActionBar({
  anchorRect,
  label,
  lead = [],
  actions,
  overflow,
  overflowEnd,
  trail,
  glance,
}: {
  /** Where the words are, in the overlay's coordinates. */
  anchorRect: SelectionOverlayRect;
  label: string;
  /** Choices ahead of the actions (a mark's colors), always in the bar. */
  lead?: readonly ReactNode[];
  actions: readonly BarAction[];
  /** The actions the user keeps behind "more". */
  overflow: readonly BarAction[];
  /** What "more" ends with, set apart from the actions; it alone brings up no "more". */
  overflowEnd?: BarAction;
  /** The last action, always in the bar. */
  trail?: BarAction;
  /** What a plugin says of the words by itself, in a card of its own; `key` names the words. */
  glance?: SelectionGlanceSource & { key: string };
}) {
  const { containerRef, menuRef, position } = useAnchoredMenuPosition(anchorRect);
  const capacity = useActionBarCapacity(containerRef, {
    lead: lead.length,
    actions: actions.map((action) => ({ plugin: isPluginAction(action) })),
    hasMore: overflow.length > 0,
    hasTrail: trail !== undefined,
  });
  const shown = actions.slice(0, capacity);
  const behindMore = [...actions.slice(capacity), ...overflow].map(overflowEntry);
  const firstPlugin = shown.findIndex(isPluginAction);

  return (
    <div ref={containerRef} className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      <div
        ref={menuRef}
        role="toolbar"
        aria-label={label}
        onMouseDown={keepSelection}
        className="ra-motion-overlay-pop pointer-events-auto absolute flex max-w-[calc(100%-1.25rem)] items-center gap-0.5 rounded-surface border border-border bg-[var(--ra-main-surface-color)] p-1 pointer-coarse:gap-0 shadow-[0_4px_16px_-6px_rgba(28,25,23,0.25)]"
        style={position}
      >
        {lead}
        {lead.length > 0 && <BarDivider />}
        {shown.map((action, index) => (
          <span key={action.id} className="contents">
            {index === firstPlugin && <BarDivider />}
            <BarButton action={action} />
          </span>
        ))}
        <MenuOverflow
          entries={behindMore}
          moreGroups={overflowEnd && behindMore.length > 0 ? [[overflowEntry(overflowEnd)]] : []}
          size="sm"
        />
        {trail && (
          <>
            <BarDivider />
            <BarButton action={trail} />
          </>
        )}
      </div>
      {glance && (
        <SelectionGlance
          key={`${glance.action.key} ${glance.key}`}
          action={glance.action}
          input={glance.input}
          barRef={menuRef}
          barTop={position.top}
          anchorRect={anchorRect}
        />
      )}
    </div>
  );
}
