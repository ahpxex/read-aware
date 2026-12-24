import { isEditableKeyTarget } from "./app-keydown";
import { isMobileOS } from "./environment";

/** Less than any screen keyboard takes, and more than a browser's or a system's own bars. */
const KEYBOARD_LEAST_PX = 150;

/** The page's height without a keyboard, by its width: a turned phone has another. */
const fullHeights = new Map<number, number>();
const listeners = new Set<() => void>();
let open = false;

/**
 * The shells shorten the page to what the keyboard leaves and say nothing else
 * about it. So it is a page that became much shorter while something in it
 * takes typing; without that, a shorter page is a window made smaller (Android
 * can split its screen), and is the height to go by from then on.
 */
function measure(): void {
  const { innerWidth: width, innerHeight: height } = window;
  const field = document.activeElement;
  const typing = field !== null && isEditableKeyTarget(field);
  const full = typing ? Math.max(height, fullHeights.get(width) ?? 0) : height;
  fullHeights.set(width, full);
  const next = typing && full - height > KEYBOARD_LEAST_PX;
  if (next === open) return;
  open = next;
  for (const listener of listeners) listener();
}

/** Starts following a phone's on-screen keyboard; the app does so once, as it starts. */
export function watchScreenKeyboard(): () => void {
  if (!isMobileOS()) return () => {};
  measure();
  window.addEventListener("resize", measure);
  return () => {
    window.removeEventListener("resize", measure);
    fullHeights.clear();
    open = false;
  };
}

/** Whether a phone's on-screen keyboard is up, taking the bottom of the page. */
export function isScreenKeyboardOpen(): boolean {
  return open;
}

export function subscribeScreenKeyboard(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
