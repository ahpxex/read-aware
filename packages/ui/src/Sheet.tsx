import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type TransitionEvent,
} from "react";
import { cn } from "./lib/cn";
import { useEscapeLayer } from "./lib/escape-layers";
import { motionReduced } from "./lib/reduced-motion";
import { useDrawerDragDismiss } from "./lib/useDrawerDragDismiss";
import { usePanelSwipeDismiss } from "./lib/usePanelSwipeDismiss";
import { useRetainedWhileClosing } from "./lib/useRetainedWhileClosing";

export type SheetContent = {
  /** Names the sheet for assistive tech; the content says what it is. */
  title: string;
  /** Owns its own scrolling inside the sheet. */
  body: ReactNode;
  /** `content` (default) when not given. */
  height?: SheetHeight;
  /**
   * The body reaches the screen's bottom edge, so that text scrolls all the way
   * down, and keeps its own end clear of the home indicator (`--ra-safe-bottom`).
   */
  toEdge?: boolean;
};

/**
 * `content` is as high as what it holds, up to about half the screen. The others
 * keep their height whatever they hold, so that text still being written does
 * not push the sheet up as it is read: `half`, `most` with the page's top left in
 * sight, and `full`, the screen below the status bar.
 */
export type SheetHeight = "content" | "half" | "most" | "full";

/** Longer than the collapse takes. */
const COLLAPSE_LIMIT_MS = 400;

const HEIGHTS: Record<SheetHeight, string> = {
  content: "max-h-[min(56dvh,30rem)]",
  half: "h-[46dvh]",
  most: "h-[80dvh]",
  full: "h-[calc(100dvh-var(--ra-safe-top)-0.75rem)]",
};

/**
 * A phone's sheet rising from the bottom edge of its container, one content
 * at a time. It grows by a grid-rows collapse that keeps painting its content
 * until the collapse ends, and closes by pulling it down, by swiping it away to
 * the left, by a tap beside it or Escape.
 *
 * A gesture that closes it has already carried it out of view (pulled to zero
 * height, or slid off to the left and faded), so that close skips the
 * collapse: replaying it would bring the sheet back for a moment before it
 * shrank away again.
 */
export function Sheet<K extends string>({
  active,
  render,
  onClose,
  onClosed,
  scrim = true,
}: {
  active: K | null;
  render: (key: K) => SheetContent;
  onClose: () => void;
  /** The sheet has gone out of view, and lets go of its content. */
  onClosed?: () => void;
  /** Without one, what is under the sheet stays lit and in reach; the caller closes it by a press there. */
  scrim?: boolean;
}) {
  const { shown, settle: release } = useRetainedWhileClosing(active);
  const open = active !== null;
  // One that comes with the sheet already open rises too: it is painted closed first.
  const [risen, setRisen] = useState(!open);
  useEffect(() => {
    if (risen) return;
    const frame = window.requestAnimationFrame(() => setRisen(true));
    return () => window.cancelAnimationFrame(frame);
  }, [risen]);
  const closedRef = useRef(onClosed);
  useEffect(() => {
    closedRef.current = onClosed;
  });
  const closing = !open && shown !== null;
  const settle = useCallback(() => {
    if (!closing) return;
    release();
    closedRef.current?.();
  }, [closing, release]);
  const content = shown !== null ? render(shown) : null;
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const growRef = useRef<HTMLDivElement | null>(null);
  // The current close came from a gesture (see above); the next open resets it.
  const [gestureClosed, setGestureClosed] = useState(false);
  if (open && gestureClosed) setGestureClosed(false);
  const dismissByGesture = () => {
    setGestureClosed(true);
    onClose();
  };
  // Whatever holds the focus: a sheet with nothing in it to press takes none.
  useEscapeLayer(open, onClose);
  useDrawerDragDismiss(growRef, { open, onDismiss: dismissByGesture });
  usePanelSwipeDismiss(sheetRef, { open, enabled: open, exit: "left", onDismiss: dismissByGesture });
  // No collapse runs to report its end, so let go of the content now.
  useLayoutEffect(() => {
    if (gestureClosed || motionReduced()) settle();
  }, [gestureClosed, settle]);
  // A collapse that was cut short, or never ran, reports nothing.
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(settle, COLLAPSE_LIMIT_MS);
    return () => window.clearTimeout(timer);
  }, [closing, settle]);

  const onCollapseEnd = (event: TransitionEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && event.propertyName === "grid-template-rows") settle();
  };

  return (
    <>
      {/* A tap beside the sheet closes it rather than reaching the book. */}
      {scrim && (
        <div
          aria-hidden="true"
          onClick={onClose}
          className={cn(
            "ra-scrim absolute inset-0 z-30 bg-scrim-soft transition-opacity duration-250 motion-reduce:transition-none",
            open && risen ? "opacity-100" : "opacity-0",
            open ? "pointer-events-auto" : "pointer-events-none",
          )}
        />
      )}
      {/* The dialog is the element the swipe moves: the swipe only takes
          touches whose nearest dialog is its own element. */}
      <div
        ref={sheetRef}
        role="dialog"
        aria-label={content?.title}
        aria-hidden={!open}
        inert={!open}
        className="pointer-events-auto absolute inset-x-0 bottom-0 z-30"
      >
        <div
          ref={growRef}
          onTransitionEnd={onCollapseEnd}
          className={cn(
            "grid transition-[grid-template-rows] duration-250 ease-out motion-reduce:transition-none",
            open && risen ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
            !open && gestureClosed && "transition-none",
          )}
        >
          <div className="min-h-0 overflow-hidden">
            {content && (
              <div
                style={
                  {
                    paddingLeft: "var(--ra-safe-left)",
                    paddingRight: "var(--ra-safe-right)",
                    paddingBottom: content.toEdge ? undefined : "var(--ra-safe-bottom)",
                    backgroundColor: "var(--ra-main-surface-color)",
                    // What pinned headers inside the sheet paint over scrolling rows with.
                    "--ra-panel-surface": "var(--ra-main-surface-color)",
                  } as CSSProperties
                }
                className={cn(
                  "flex flex-col rounded-t-surface border-t",
                  // Its edge parts it from a page that is not dimmed.
                  scrim ? "border-border/70" : "border-border-strong",
                  HEIGHTS[content.height ?? "content"],
                )}
              >
                <span
                  aria-hidden="true"
                  className="mx-auto mt-2 block h-1 w-9 shrink-0 rounded-full bg-border-strong"
                />
                <div className="h-2 shrink-0" />
                {/* The sheet already clears the home indicator, unless the body does. */}
                <div
                  style={content.toEdge ? undefined : ({ "--ra-safe-bottom": "0px" } as CSSProperties)}
                  className="flex min-h-0 flex-1 flex-col"
                >
                  {content.body}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
