import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { inNotices, Sheet, type SheetHeight } from "@read-aware/ui";

type PluginSheetProps = {
  /** What is open, null for nothing. Another one takes its place without the sheet leaving. */
  openId: string | number | null;
  label: string;
  height?: SheetHeight;
  /**
   * False for a sheet about words of the text under it, which stays in reach:
   * another word there takes the sheet over, a press beside the words closes it.
   */
  scrim?: boolean;
  /** Called once the sheet is out of view, so its content is whole until then. */
  onClose: () => void;
  children: ReactNode;
};

/** A plugin's view on a phone: a sheet over the whole app, where a window has a dialog or a card. */
export function PluginSheet({ openId, label, height = "most", scrim = true, onClose, children }: PluginSheetProps) {
  const [leaving, setLeaving] = useState<string | number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const open = openId !== null && openId !== leaving;
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => {
    if (!open || scrim) return;
    const onPress = (event: MouseEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return;
      if (event.target instanceof Element && inNotices(event.target)) return;
      if (event.target instanceof Element && event.target.closest("[data-pickable]")) {
        closeRef.current();
        return;
      }
      event.stopPropagation();
      setLeaving(openId);
    };
    window.addEventListener("click", onPress, true);
    return () => window.removeEventListener("click", onPress, true);
  }, [open, openId, scrim]);

  return createPortal(
    <div ref={rootRef} data-ui-portal="" className="pointer-events-none fixed inset-0 z-[70]">
      <Sheet
        active={open ? "view" : null}
        scrim={scrim}
        onClose={() => setLeaving(openId)}
        onClosed={() => {
          if (openId !== null) onClose();
        }}
        render={() => ({
          title: label,
          height,
          toEdge: true,
          body: (
            <div className="flex min-h-0 flex-1 flex-col px-[var(--ra-surface-inset)] pt-2 font-sans text-sm leading-relaxed text-fg-muted [--ra-surface-inset:1.25rem]">
              {children}
            </div>
          ),
        })}
      />
    </div>,
    document.body,
  );
}
