import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "./lib/cn";
import { useEscapeLayer } from "./lib/escape-layers";
import { useModalFocus } from "./lib/modal-focus";
import { useBodyScrollLock } from "./lib/scroll-lock";
import { overlayInsetClassName } from "./overlay-inset";

type DialogProps = {
  open: boolean;
  onClose: () => void;
  title?: string;
  "aria-label"?: string;
  children: ReactNode;
  className?: string;
  backdrop?: "blur" | "dim";
  /**
   * Caps the panel to the window, clear of the safe areas, and lays its body out as a column, so a
   * child given `min-h-0 flex-1` scrolls inside the dialog rather than the
   * dialog outgrowing the window. The panel still hugs shorter content.
   */
  bounded?: boolean;
};

const EXIT_DURATION_MS = 240;

/**
 * A dialog's title line. Dialog renders one for `title`; a caller that lays
 * out its own title row (a title with trailing actions) renders it in the body
 * instead and names the panel with `aria-label`.
 */
export function DialogTitle({ id, className, children }: { id?: string; className?: string; children: ReactNode }) {
  return (
    <h2 id={id} className={cn("text-balance text-lg font-semibold tracking-tight text-fg", className)}>
      {children}
    </h2>
  );
}

export function Dialog({
  open,
  onClose,
  title,
  "aria-label": ariaLabel,
  children,
  className,
  backdrop = "blur",
  bounded = false,
}: DialogProps) {
  const id = useId();
  const titleId = `${id}-title`;
  const panelRef = useRef<HTMLElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const enterRafRef = useRef<number | null>(null);
  const [isPresent, setIsPresent] = useState(open);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    if (enterRafRef.current != null) {
      window.cancelAnimationFrame(enterRafRef.current);
      enterRafRef.current = null;
    }

    if (closeTimerRef.current != null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }

    if (open) {
      setIsPresent(true);
      enterRafRef.current = window.requestAnimationFrame(() => {
        setIsVisible(true);
        enterRafRef.current = null;
      });
      return;
    }

    setIsVisible(false);
    closeTimerRef.current = window.setTimeout(() => {
      setIsPresent(false);
      closeTimerRef.current = null;
    }, EXIT_DURATION_MS);
  }, [open]);

  useEffect(() => {
    return () => {
      if (enterRafRef.current != null) {
        window.cancelAnimationFrame(enterRafRef.current);
      }
      if (closeTimerRef.current != null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  // Escape closes the dialog unless a menu or dialog opened over it is open.
  useEscapeLayer(open, onClose);

  useBodyScrollLock(isPresent);

  useModalFocus(open, panelRef);

  useEffect(() => {
    if (!isVisible) return;
    // The panel is usable from its first commit, a frame before this runs. A
    // reader (or the body, for its own first field) who has already put the
    // focus inside keeps it: taking it back would lose the next key press.
    const panel = panelRef.current;
    if (panel && !panel.contains(panel.ownerDocument.activeElement)) panel.focus({ preventScroll: true });
  }, [isVisible]);

  // Render on the same commit that `open` flips true. Waiting for the presence
  // effect made async-backed dialogs feel inert until a later render.
  if (!open && !isPresent) return null;

  return createPortal(
    <div className={cn("fixed inset-0 z-[70] flex items-center justify-center", overlayInsetClassName)}>
      <button
        type="button"
        aria-hidden="true"
        onMouseDown={onClose}
        className={cn(
          "ra-scrim absolute inset-0 bg-scrim transition-opacity duration-220 ease-[var(--ra-ease-out-quart)] motion-reduce:transition-none",
          backdrop === "blur" && "backdrop-blur-sm",
          isVisible ? "opacity-100" : "opacity-0",
        )}
      />
      <section
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={!title ? ariaLabel : undefined}
        className={cn(
          // `outline-none`: the panel is focused programmatically on open so
          // that Escape and screen readers land inside the dialog — it is not
          // a control the user tabbed to. Left alone, the browser paints its
          // own focus ring on it (a blue `outline: auto`), and only sometimes:
          // :focus-visible matches programmatic focus after keyboard use but
          // not after a click, so the ring appeared at random. The dialog is
          // already unmistakable from its backdrop and elevation.
          // The inset is a variable so a scrolling region can bleed to the
          // panel's sides by exactly as much (surfaceBleedClassName); a caller
          // changes it with `[--ra-surface-inset:…]` rather than `p-*`.
          "relative w-full max-w-lg rounded-surface border border-border bg-[var(--ra-main-surface-color)] p-[var(--ra-surface-inset)] font-sans text-fg outline-none [--ra-surface-inset:2rem]",
          "transition-[opacity,translate,scale] duration-280 ease-[var(--ra-ease-out-quint)] motion-reduce:transition-none",
          bounded && "flex max-h-full flex-col",
          isVisible ? "translate-y-0 scale-100 opacity-100" : "translate-y-4 scale-[0.985] opacity-0",
          className,
        )}
        onMouseDown={(event) => {
          event.stopPropagation();
        }}
      >
        {title && (
          <DialogTitle id={titleId} className={cn("mb-3", bounded && "shrink-0")}>
            {title}
          </DialogTitle>
        )}
        <div className={cn("text-sm leading-relaxed text-fg-muted", bounded && "flex min-h-0 flex-1 flex-col")}>
          {children}
        </div>
      </section>
    </div>,
    document.body,
  );
}
