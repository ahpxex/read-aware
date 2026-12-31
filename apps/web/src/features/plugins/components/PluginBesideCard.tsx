import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { inNotices, safeViewport, ScrollArea, useEscapeLayer } from "@read-aware/ui";
import { besidePlacement } from "../lib/beside-placement";
import type { PluginResultAnchor } from "./plugin-view-types";

type PluginBesideCardProps = {
  anchor: PluginResultAnchor;
  label: string;
  onClose: () => void;
  children: ReactNode;
};

/**
 * A view about some words of the view under it, beside those words. Popover
 * hangs off a trigger button of its own; this one off a place in a text.
 *
 * It is put away by Escape, by scrolling the text and by a press anywhere else.
 * That press does nothing more, so one beside the dialog does not close the
 * dialog too, except on another word, whose card then takes this one's place.
 */
export function PluginBesideCard({ anchor, label, onClose, children }: PluginBesideCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [{ left, width, maxHeight, edge }] = useState(() =>
    besidePlacement(anchor.rect, safeViewport(), window.innerHeight),
  );
  useEscapeLayer(true, onClose);

  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => {
    const outside = (event: Event) => {
      return !(event.target instanceof Node && cardRef.current?.contains(event.target));
    };
    const onPress = (event: MouseEvent) => {
      // The second press of a double click is still about the word the first one opened this for.
      if (!outside(event) || event.detail > 1) return;
      if (event.target instanceof Element && inNotices(event.target)) return;
      if (!(event.target instanceof Element && event.target.closest("[data-pickable]"))) event.stopPropagation();
      closeRef.current();
    };
    const onMove = (event: Event) => {
      if (outside(event)) closeRef.current();
    };
    window.addEventListener("mousedown", onPress, true);
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      window.removeEventListener("mousedown", onPress, true);
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
    };
  }, []);

  // The card has the keyboard while it is open, and the word it came from after.
  useEffect(() => {
    const previous = document.activeElement;
    const card = cardRef.current;
    card?.focus({ preventScroll: true });
    return () => {
      if (
        previous instanceof HTMLElement &&
        previous.isConnected &&
        (document.activeElement === document.body || card?.contains(document.activeElement))
      )
        previous.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <div
      ref={cardRef}
      data-ui-portal=""
      role="dialog"
      tabIndex={-1}
      aria-label={label}
      style={{ left, width, maxHeight, ...edge }}
      className="fixed z-[70] flex flex-col overflow-hidden rounded-surface border border-border bg-[var(--ra-main-surface-color)] font-sans text-sm leading-relaxed text-fg-muted shadow-[0_8px_28px_-8px_rgba(28,25,23,0.32)] outline-none"
    >
      <ScrollArea className="min-h-0 p-4">{children}</ScrollArea>
    </div>,
    document.body,
  );
}
