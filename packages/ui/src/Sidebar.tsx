import { type ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { cn } from "./lib/cn";
import { useEscapeLayer } from "./lib/escape-layers";
import { useBodyScrollLock } from "./lib/scroll-lock";

type SidebarProps = {
  side?: "left" | "right";
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  width?: string;
  label: string;
  className?: string;
};

export function Sidebar({ side = "left", open, onClose, children, width = "w-72", label, className }: SidebarProps) {
  const sidebarRef = useRef<HTMLElement>(null);

  // Escape closes the panel, and the layer marks it handled so the page
  // underneath does not also back out on it.
  useEscapeLayer(open, onClose);

  useBodyScrollLock(open);

  useEffect(() => {
    if (!open) return;
    // Focus the panel itself on open, as Dialog does: Tab reaches its first
    // control. Focusing that control directly would raise a phone's keyboard
    // whenever the panel leads with a field.
    sidebarRef.current?.focus();
  }, [open]);

  // Trap focus within sidebar
  useEffect(() => {
    if (!open) return;
    const el = sidebarRef.current;
    if (!el) return;

    function trapFocus(e: KeyboardEvent) {
      if (e.key !== "Tab") return;
      const focusables = el!.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      // The panel itself holds focus on open; Shift+Tab from it wraps too.
      if (e.shiftKey && (document.activeElement === first || document.activeElement === el)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", trapFocus);
    return () => document.removeEventListener("keydown", trapFocus);
  }, [open]);

  // Portaled to the body like Dialog: a fixed overlay inside a transformed
  // ancestor (a page's entrance motion) would otherwise be laid out against
  // that ancestor instead of the viewport.
  return createPortal(
    <>
      <div
        className={cn(
          "ra-scrim fixed inset-0 z-40 bg-stone-950/10 backdrop-blur-sm transition-opacity duration-220 ease-[var(--ra-ease-out-quart)] motion-reduce:transition-none",
          open ? "opacity-100" : "pointer-events-none opacity-0",
        )}
        onClick={() => {
          if (open) onClose();
        }}
        aria-hidden
      />
      <aside
        ref={sidebarRef}
        tabIndex={-1}
        role="dialog"
        aria-label={label}
        aria-modal={open || undefined}
        className={cn(
          "fixed top-0 z-50 h-full border-border bg-paper outline-none transition-transform duration-200",
          // The panel runs to the window's edges; its content stays clear of the safe areas.
          "pt-[var(--ra-safe-top,0px)] pb-[var(--ra-safe-bottom,0px)]",
          side === "left"
            ? "left-0 border-r pl-[var(--ra-safe-left,0px)]"
            : "right-0 border-l pr-[var(--ra-safe-right,0px)]",
          open ? "translate-x-0" : side === "left" ? "-translate-x-full" : "translate-x-full",
          width,
          className,
        )}
        aria-hidden={!open}
        // Off-screen while closed: out of the tab order too, not just the a11y tree.
        inert={!open}
      >
        {children}
      </aside>
    </>,
    document.body,
  );
}
