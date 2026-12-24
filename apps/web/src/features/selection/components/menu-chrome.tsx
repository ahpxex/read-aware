import type { ReactNode, Ref, CSSProperties, MouseEvent } from "react";
import { cn } from "@read-aware/ui/cn";
import { FINGER_SIZE } from "@/features/menus";

/** Quiet, monochrome ghost button — matches the design system's menu surfaces. */
export const menuActionClass = cn(
  "rounded-control text-fg-muted hover:bg-fg/5 hover:text-fg focus-visible:ring-fg",
  FINGER_SIZE,
);

/** Hairline divider separating action groups within the bar. */
export function MenuDivider() {
  return <span aria-hidden="true" className="mx-0.5 h-5 w-px shrink-0 bg-border" />;
}

/** A press on the bar must not end a selection in the same document. */
const keepSelection = (event: MouseEvent) => event.preventDefault();

/**
 * The bar floating over the words it acts on, in an overlay covering the
 * surface it may use (`useAnchoredMenuPosition` measures both).
 */
export function FloatingBar({
  containerRef,
  menuRef,
  position,
  label,
  className,
  children,
}: {
  containerRef: Ref<HTMLDivElement>;
  menuRef: Ref<HTMLDivElement>;
  position: CSSProperties;
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div ref={containerRef} className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      <div
        ref={menuRef}
        role={label ? "toolbar" : undefined}
        aria-label={label}
        onMouseDown={keepSelection}
        className={cn(
          "ra-motion-overlay-pop pointer-events-auto absolute flex max-w-[calc(100%-1.25rem)] flex-wrap items-center gap-0.5 rounded-surface border border-border bg-[var(--ra-main-surface-color)] p-1 pointer-coarse:gap-0 shadow-[0_4px_16px_-6px_rgba(28,25,23,0.25)]",
          className,
        )}
        style={position}
      >
        {children}
      </div>
    </div>
  );
}
