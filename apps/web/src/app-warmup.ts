import { agentWorkspace, annotationsWorkspace, readerWorkspace, settingsDialog, statsWorkspace } from "./app-surfaces";
import { warmupBookPickerNative } from "./features/library";
import { startTextServices } from "./platform/text-services";

/**
 * Idle-time warmup for the lazily-split surfaces (see App.tsx, app-surfaces.tsx).
 *
 * The shelf renders from a lean critical chunk; everything else is fetched
 * once the main thread goes idle, so by the time a human clicks a book or
 * opens a panel the code is already warm and the Suspense fallbacks never
 * show. `import()` de-dupes against React.lazy's own imports (same modules),
 * and a failed prefetch is harmless — the real render retries the import.
 *
 * Two stages by likely-next-click: the Context page first (it drags the whole
 * chat stack — ChatTranscript → Streamdown → shiki — and is one click away
 * from boot), then the reader engine and the rest on a follow-up idle slot so
 * their evaluation doesn't stall the context stack's.
 */
function onIdle(work: () => void, timeout: number): void {
  // WKWebView has no requestIdleCallback — fall back to a short timeout that
  // lands well after first paint and the initial library load.
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(work, { timeout });
  } else {
    window.setTimeout(work, Math.min(timeout, 1500));
  }
}

// A failed prefetch is harmless: the surface's own render retries the import.
const prefetch = (surface: { preload(): Promise<unknown> }) => void surface.preload().catch(() => {});

export function scheduleIdleWarmup(): void {
  onIdle(() => {
    prefetch(agentWorkspace);
    prefetch(annotationsWorkspace);
    // macOS runs the open panel XPC warmup in the UI process, independent of the
    // webview's JS prefetch above, once the shelf is already mounted and painted.
    void warmupBookPickerNative();
    // The selection menu and the settings catalog list the platform's text
    // services (Look Up, Android's text apps); a failed read logs itself.
    void startTextServices();

    onIdle(() => {
      prefetch(readerWorkspace);
      prefetch(statsWorkspace);
      prefetch(settingsDialog);
      void import("./features/reader/lib/foliate-engine").then((engine) => {
        engine.preloadFoliateEngine();
      });
    }, 4000);
  }, 2000);
}
