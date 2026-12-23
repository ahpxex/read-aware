import { invoke } from "./ipc";
import { isIOS, isMobileOS, isTauri } from "./environment";

let hiddenNow = false;
/** The top inset last seen with the status bar shown, by the window's orientation. */
const shownInset: { portrait: number; landscape: number } = { portrait: 0, landscape: 0 };

/**
 * Keep `--ra-safe-top-full` (see index.css) at the inset the shown status bar
 * takes while the bar is hidden. Android's shell reports that inset itself. On
 * iOS there is only `env(safe-area-inset-top)`: iOS 26 keeps it when the bar
 * goes, with or without a notch, but UIKit does not promise that for the older
 * versions the app runs on, so the value is read before the bar is hidden.
 */
function holdTopInset(): void {
  const root = document.documentElement;
  const orientation = window.innerWidth > window.innerHeight ? "landscape" : "portrait";
  if (!hiddenNow) shownInset[orientation] = parseFloat(getComputedStyle(root).getPropertyValue("--ra-safe-top")) || 0;
  root.style.setProperty("--ra-safe-top-full", `max(var(--ra-safe-top), ${shownInset[orientation]}px)`);
}

/**
 * Show/hide the mobile system status bar (immersive reading). Android goes
 * through MainActivity, iOS through an ObjC bridge on the root view
 * controller; desktop is a no-op — macOS has its own traffic-light treatment.
 */
export async function setStatusBarHidden(hidden: boolean): Promise<void> {
  if (!isTauri() || !isMobileOS()) return;
  if (isIOS()) {
    if (hidden) holdTopInset();
    if (hidden !== hiddenNow) {
      if (hidden) window.addEventListener("resize", holdTopInset);
      else window.removeEventListener("resize", holdTopInset);
    }
    hiddenNow = hidden;
  }
  try {
    await invoke("set_status_bar_hidden", { hidden });
  } catch {
    // Older shell builds without the command — reading works fine without
    // the immersive bar, so stay quiet.
  }
}
