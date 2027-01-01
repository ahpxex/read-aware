import { useEffect, useEffectEvent } from "react";
import { BACK_REQUEST_EVENT } from "../platform/back-navigation";

/** The app-level layers the Android back gesture unwinds, top first. */
export type BackLayers = {
  settingsOpen: boolean;
  searchOpen: boolean;
  shelfSelecting: boolean;
  bookOpen: boolean;
  /** A page's own search, opened from a phone's header. */
  pageSearching: boolean;
  /** A primary destination other than the shelf is showing. */
  inSecondary: boolean;
  /** The page shows one collection of its books. */
  inCollection: boolean;
};

export type BackStep =
  "settings" | "search" | "selection" | "book" | "pageSearch" | "secondary" | "collection" | "background";

/**
 * The one layer a back press closes: dialogs and selection first, then the
 * open book, a page's search, an open collection, then pushed shelf surfaces. At the shelf
 * root it backgrounds the app.
 */
export function nextBackStep(layers: BackLayers): BackStep {
  if (layers.settingsOpen) return "settings";
  if (layers.searchOpen) return "search";
  if (layers.shelfSelecting) return "selection";
  if (layers.bookOpen) return "book";
  if (layers.pageSearching) return "pageSearch";
  if (layers.inCollection) return "collection";
  if (layers.inSecondary) return "secondary";
  return "background";
}

/**
 * Answers the Android back button/gesture, relayed by the shell as
 * BACK_REQUEST_EVENT, by unwinding one layer per press. Every request is
 * consumed: one that fell through would let the shell finish the activity,
 * which tears down the Tauri process and makes every return a cold start.
 * A surface owning a deeper layer claims the request first through
 * `registerBackInterceptor`, whose listener always runs before this one.
 */
export function useBackNavigation(layers: BackLayers, unwind: Record<BackStep, () => void>): void {
  const onBackRequest = useEffectEvent((event: Event) => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    unwind[nextBackStep(layers)]();
  });
  useEffect(() => {
    window.addEventListener(BACK_REQUEST_EVENT, onBackRequest);
    return () => window.removeEventListener(BACK_REQUEST_EVENT, onBackRequest);
  }, []);
}
