/**
 * Runtime bundle identity — WHICH app is running, independent of how the
 * frontend was served (dev server vs bundled dist).
 *
 * `productName` is the signal: the dev desktop config (tauri.dev.conf.json)
 * names the app "ReadAware Dev", and that survives a release-mode vite build
 * — exactly the build where every VITE_* env default (`.env.development`) is
 * absent. This is what lets the sync layer hold its invariant: a
 * dev- or e2e-IDENTIFIED bundle never defaults to the production relay, no matter
 * how it was built (see sync/relay-url.ts defaultRelayUrl).
 *
 * Hydrated at boot (`getName` is async IPC); boot must succeed before any
 * consumer can ask. An identity failure stops boot rather than guessing prod.
 */
import { isTauri } from "./environment";

/** Pure marker test — the dev config's productName family. */
export function isDevProductName(name: string): boolean {
  return name.startsWith("ReadAware Dev");
}

/** The end-to-end build (tauri.e2e.conf.json) and the test runtime plugin authors get. */
export function isE2EProductName(name: string): boolean {
  return name === "ReadAware E2E";
}

let devBundle = false;
let e2eBundle = false;

/** Boot-time hydrate; safe to call repeatedly, resolved once. */
export async function hydrateAppIdentity(): Promise<void> {
  if (!isTauri()) return;
  const { getName } = await import("@tauri-apps/api/app");
  const name = await getName();
  devBundle = isDevProductName(name);
  e2eBundle = isE2EProductName(name);
}

export function isDevBundle(): boolean {
  return devBundle;
}

/**
 * Whether this is a bundle readers never get: the dev app or an end-to-end
 * build. Neither may reach the production relay by default or update itself,
 * though both can carry a frontend built in production mode.
 */
export function isInternalBundle(): boolean {
  return devBundle || e2eBundle;
}

/**
 * The app-link scheme this bundle registered with the OS. It comes from the
 * same config as `productName`: tauri.dev.conf.json gives the dev bundle
 * `readaware-dev`, and a build from the main config registers `readaware`
 * even when its frontend comes from the dev server (`tauri android dev`), so
 * how the frontend is served says nothing about which links reach it.
 */
export function appLinkScheme(): "readaware" | "readaware-dev" {
  return isDevBundle() ? "readaware-dev" : "readaware";
}
