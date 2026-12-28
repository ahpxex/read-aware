/**
 * The single seam for what the webview hands to another application: a link to
 * the browser, a file to show in its folder. App code imports `openUrl` and
 * `revealItemInDir` from HERE, never from `@tauri-apps/plugin-opener`
 * (dependency-cruiser `opener-plugin-only-in-native-opener`); the signatures
 * match the plugin's. In an isolated e2e instance the test hears of it instead
 * (`opener.url` and `opener.reveal` stand-ins), as with `native-dialog.ts`.
 */
import { openUrl as openUrlNative, revealItemInDir as revealNative } from "@tauri-apps/plugin-opener";
import { standIns } from "./stand-ins";

export async function openUrl(url: string): Promise<void> {
  const stand = standIns();
  if (stand) await stand.answer("opener.url", { url });
  else await openUrlNative(url);
}

export async function revealItemInDir(path: string): Promise<void> {
  const stand = standIns();
  if (stand) await stand.answer("opener.reveal", { path });
  else await revealNative(path);
}
