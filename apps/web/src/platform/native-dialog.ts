/**
 * The single seam for native dialogs the webview opens. App code imports
 * `open` and `ask` from HERE, never from `@tauri-apps/plugin-dialog`
 * (dependency-cruiser `dialog-plugin-only-in-native-dialog`); the signatures
 * match the plugin's.
 *
 * Why the seam exists: the desktop e2e tests run the app as an isolated
 * Understudy instance, whose page offers stand-ins (`stand-ins.ts`). A native
 * panel can neither be driven by the test's synthetic events nor be shown in
 * front of the user, so there the test answers the dialog instead (Understudy's
 * `dialog.open` and `dialog.message` stand-ins). Every other launch opens the
 * native dialog. The panels the native side opens itself (the macOS book panel,
 * the folder picker, save dialogs) ask the same stand-ins in
 * `src-tauri/src/stand_ins.rs`.
 */
import {
  ask as askNative,
  type ConfirmDialogOptions,
  open as openNative,
  type OpenDialogOptions,
  type OpenDialogReturn,
} from "@tauri-apps/plugin-dialog";
import { standIns } from "./stand-ins";

/** The plugin's `open`: chosen paths, or `null` when the user cancels. */
export async function open<T extends OpenDialogOptions>(options: T): Promise<OpenDialogReturn<T>> {
  const stand = standIns();
  if (!stand) return openNative(options);
  const paths = (await stand.answer("dialog.open", {
    title: options.title,
    directory: options.directory ?? false,
    multiple: options.multiple ?? false,
    filters: options.filters ?? [],
    defaultPath: options.defaultPath,
  })) as string[] | null;
  if (paths === null) return null as OpenDialogReturn<T>;
  return (options.multiple ? paths : (paths[0] ?? null)) as OpenDialogReturn<T>;
}

/** The plugin's `ask`: whether the user confirmed. */
export async function ask(message: string, options: ConfirmDialogOptions = {}): Promise<boolean> {
  const stand = standIns();
  if (!stand) return askNative(message, options);
  const confirmed = await stand.answer("dialog.message", {
    title: options.title,
    message,
    kind: options.kind ?? "info",
    buttons: [options.okLabel ?? "Yes", options.cancelLabel ?? "No"],
  });
  return confirmed === true;
}
