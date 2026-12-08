/**
 * The operating system's text services, offered from the reader's own
 * selection menu (issue #55). The reader draws its own menu, so the system's
 * text menu never appears over a book; these give back what it would offer:
 *
 * - macOS and iOS: Look Up, the system dictionary.
 * - Android: each installed app that accepts selected text
 *   (`ACTION_PROCESS_TEXT`: offline dictionaries, translators), and Share.
 *
 * The native side (`src-tauri/src/text_services.rs`) reports what this host
 * can do, so the menu never offers an item the platform cannot perform.
 * Android's app list changes while ReadAware runs (apps are installed and
 * removed), so it is re-read whenever the app returns to the foreground.
 */
import { ERR_TEXT_SERVICE_UNAVAILABLE, errorCode } from "@read-aware/core";
import { invoke } from "./ipc";
import { isTauri } from "./environment";
import { createLogger } from "./logger";

const log = createLogger("text-services");

/** An installed Android app that accepts selected text. */
export type TextApp = {
  package: string;
  activity: string;
  /** The app's own (system-localized) label. */
  label: string;
  /** Launcher icon as a PNG data URL, when it rendered. */
  icon: string | null;
};

export type TextServices = {
  /** The system dictionary (macOS, iOS). */
  lookUp: boolean;
  /** The system share sheet (Android). */
  share: boolean;
  /** Text-processing apps (Android), sorted by label. */
  apps: readonly TextApp[];
};

/** A rect in CSS pixels from the top-left of the app's viewport. */
export type ViewportRect = { left: number; top: number; width: number; height: number };

/**
 * Text to look up and where the reader shows it: `anchor` is its first line
 * box. macOS redraws the term there (in `font`) under the Dictionary popover;
 * iPad points its popover at it.
 */
export type LookUpRequest = {
  text: string;
  anchor: ViewportRect;
  /** `families` is the computed `font-family` list in order, unquoted. */
  font?: { families: string[]; size: number };
};

const NONE: TextServices = { lookUp: false, share: false, apps: [] };

let snapshot: TextServices = NONE;
let loaded: Promise<void> | null = null;
const listeners = new Set<() => void>();

function sameServices(a: TextServices, b: TextServices): boolean {
  return (
    a.lookUp === b.lookUp &&
    a.share === b.share &&
    a.apps.length === b.apps.length &&
    a.apps.every(
      (app, index) =>
        app.package === b.apps[index]?.package &&
        app.activity === b.apps[index]?.activity &&
        app.label === b.apps[index]?.label &&
        app.icon === b.apps[index]?.icon,
    )
  );
}

function publish(next: TextServices): void {
  if (sameServices(snapshot, next)) return;
  snapshot = next;
  for (const listener of listeners) listener();
}

/**
 * Re-read what the host offers. A failed read leaves the previous snapshot in
 * place and is logged: the items are an optional shortcut beside the reader's
 * own actions, and a toast here would interrupt reading for a menu entry the
 * reader has not asked for.
 */
export async function refreshTextServices(): Promise<void> {
  if (!isTauri()) return;
  try {
    publish(await invoke<TextServices>("text_services_list"));
  } catch (error) {
    log.warn("text services could not be read; the menu keeps the previous list", error);
  }
}

function onVisibilityChange(): void {
  if (document.visibilityState !== "visible") return;
  void refreshTextServices();
}

/**
 * Read the host's text services once and keep them current from then on
 * (Android's app list is re-read on every return to the foreground).
 * Idempotent: the idle warmup starts it so the settings catalog sees the
 * items before any menu has subscribed, and the first subscriber starts it
 * otherwise.
 */
export function startTextServices(): Promise<void> {
  if (!isTauri()) return Promise.resolve();
  if (!loaded) {
    loaded = refreshTextServices();
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  return loaded;
}

/** `useSyncExternalStore` subscription. */
export function subscribeTextServices(listener: () => void): () => void {
  listeners.add(listener);
  void startTextServices();
  return () => {
    listeners.delete(listener);
  };
}

export function getTextServices(): TextServices {
  return snapshot;
}

/** Show the system dictionary for the text (macOS, iOS). */
export async function lookUpText(request: LookUpRequest): Promise<void> {
  await invoke("text_service_look_up", { request });
}

/**
 * Hand the text to one app as read-only input. When the app is gone (removed
 * since the list was read) the list is refreshed before the failure is
 * rethrown, so the menu stops offering it.
 */
export async function openTextApp(app: TextApp, text: string): Promise<void> {
  try {
    await invoke("text_service_open", { target: { package: app.package, activity: app.activity }, text });
  } catch (error) {
    if (errorCode(error) === ERR_TEXT_SERVICE_UNAVAILABLE) await refreshTextServices();
    throw error;
  }
}

/** Offer the text to the system share sheet (Android). */
export async function shareText(text: string): Promise<void> {
  await invoke("text_service_share", { text });
}
