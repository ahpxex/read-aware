import { useLayoutEffect, useMemo, useState, useSyncExternalStore, type RefObject } from "react";
import { useAtomValue } from "jotai";
import { getReaderPanelLayout, readerPanelLayoutStore } from "../lib/reader-panel-layout";
import { committedReaderPanelSizesAtom } from "../lib/reader-panel-sizes";
import { readerPinsAtom } from "../lib/reader-pins";
import { reserveReaderDocks, type ReaderDockReservation } from "../lib/reader-dock-layout";
import { useReaderPluginPanel } from "./useReaderPluginPanel";
import { useReaderResponsiveLayout } from "./useReaderResponsiveLayout";

/**
 * The room the open pinned docks take from the page, decided by the reader
 * workspace from the persisted panel layout, the pinned sides, the committed
 * dock widths and its own width. All are known before the chrome mounts (it mounts deferred,
 * and never while the reader stands by), so a book that reopens with a dock
 * open lays out once, at its final width.
 */
export function useReaderDockReservation(
  bookId: string,
  workspaceRef: RefObject<HTMLElement | null>,
): ReaderDockReservation {
  const { exclusive } = useReaderResponsiveLayout();
  const sizes = useAtomValue(committedReaderPanelSizesAtom);
  const pins = useAtomValue(readerPinsAtom);
  const layoutState = useSyncExternalStore(readerPanelLayoutStore.subscribe, readerPanelLayoutStore.getRenderSnapshot);
  const layout = useMemo(() => getReaderPanelLayout(bookId, layoutState.raw), [bookId, layoutState]);
  // The workspace spans the window, so the window's width stands in until the
  // first measurement; one observer then follows the workspace itself.
  const [workspaceWidth, setWorkspaceWidth] = useState(() => (typeof window === "undefined" ? 0 : window.innerWidth));
  useLayoutEffect(() => {
    const element = workspaceRef.current;
    if (!element) return;
    const measure = () => setWorkspaceWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [workspaceRef]);
  const leftOpen = layout.tocOpen || layout.annotationsOpen;
  const pluginPanel = useReaderPluginPanel(layout.pluginPanel);
  const rightOpen = layout.notesOpen || pluginPanel !== null;
  const { left, right } = reserveReaderDocks({ exclusive, leftOpen, rightOpen, pins, sizes, workspaceWidth });
  // A stable object per decision: the page re-lays out only when it changes.
  return useMemo(() => ({ left, right }), [left, right]);
}
