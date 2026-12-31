import { writeImage } from "@tauri-apps/plugin-clipboard-manager";
import { isMobileOS, isTauri } from "./environment";
import { copyResourceImageBytes } from "./resource-export";
import { nativeResourceFiles } from "./resource-files";

/**
 * Puts a picture on the clipboard as PNG. In the app the bytes go through the
 * clipboard-manager plugin: WKWebView rejects navigator.clipboard.write for
 * images outright (NotAllowedError, no permission prompt to grant). In a
 * browser clipboard.write is called at once, with a promise-shaped
 * ClipboardItem, so the click's user activation still covers it.
 * `report` hears of a temporary file that could not be removed.
 */
export async function copyPng(render: () => Promise<Blob>, report: (error: unknown) => void): Promise<void> {
  if (!isTauri()) return navigator.clipboard.write([new ClipboardItem({ "image/png": render() })]);
  const bytes = new Uint8Array(await (await render()).arrayBuffer());
  await (isMobileOS() ? writeImage(bytes) : copyResourceImageBytes(nativeResourceFiles, bytes, report));
}
