/**
 * A feature under test as the desktop app runs it, for integration tests:
 * its real components, hooks, domain and storage code, rendered into the
 * test's own jsdom window with what the app shell gives every screen (the
 * toast layer, English strings, the default Jotai store the app's atoms live
 * in), over a native shell that answers IPC (`native-shell.ts`). Only the
 * native side is a stand-in; the flow is found and driven through
 * Testing Library (`screen`, `user`).
 *
 * The app's module state (the default Jotai store, domain caches) is shared
 * by every test in the process, as in the app: a test sets what it relies on.
 */
import type { ReactNode } from "react";
import { act } from "react";
import { ToastProvider } from "@read-aware/ui";
import { installDom, type TestDom } from "@read-aware/ui/testing";
import { initI18n } from "@/i18n";
import { installNativeShell, type NativeShell } from "./native-shell";

export type AppDom = TestDom & {
  /** The native side: answer the commands the flow makes, fail them, read the calls. */
  native: NativeShell;
  /** A native event, delivered inside act() so the screen settles on it. */
  emit(event: string, payload?: unknown): Promise<void>;
};

/**
 * The install the app runs as (`local_device_get`), which every event the
 * app commits is stamped with. A test may answer it differently.
 */
export const TEST_DEVICE = { deviceId: "device-test", lastHlcWallMs: null, lastHlcCounter: null };

/** Browser globals app code reads beyond the ones a component needs. */
function appGlobals(window: TestDom["window"]): Record<string, unknown> {
  return {
    localStorage: window.localStorage,
    sessionStorage: window.sessionStorage,
    CustomEvent: window.CustomEvent,
    MutationObserver: window.MutationObserver,
  };
}

export async function installAppDom(options?: Parameters<typeof installDom>[0]): Promise<AppDom> {
  const dom = installDom(options);
  const extra = appGlobals(dom.window);
  const saved = Object.keys(extra).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(extra))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const native = installNativeShell()
    .answer("local_device_get", TEST_DEVICE)
    // Device-local settings (the open thread, panel sizes) are written as the
    // app changes them; the store takes them. A test about them reads the calls.
    .answer("set_kv_batch", null)
    // What can be done with selected text besides the app's own, read with every arranged menu.
    .answer("text_services_list", { lookUp: false, share: false, apps: [] })
    // The app's own fonts arrive as the reader's appearance asks for them.
    .answer("reading_fonts_stored", [])
    .answer("reading_font_keep", null)
    // Every plugin start settles which of its collections sync; nothing had to move.
    .answer("plugin_docs_sync_collections", { stamp: null });
  await initI18n("en");

  return {
    ...dom,
    native,
    render: (node: ReactNode) => dom.render(<ToastProvider>{node}</ToastProvider>),
    async emit(event, payload) {
      await act(async () => native.emit(event, payload));
    },
    async cleanup() {
      await dom.cleanup();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
      native.restore();
    },
  };
}
