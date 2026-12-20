/**
 * The single seam for native dialogs the webview opens. App code imports
 * `open` and `ask` from HERE, never from `@tauri-apps/plugin-dialog`
 * (dependency-cruiser `dialog-plugin-only-in-native-dialog`); the signatures
 * match the plugin's.
 *
 * Why the seam exists: the desktop e2e tests run the app as an isolated
 * Understudy instance, whose page has `window.__understudyStandIns`. A native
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
import { AppError, ERR_IPC_UNKNOWN } from "@read-aware/core";

type StandIns = { answer(kind: string, request: unknown): Promise<unknown> };

/** Understudy defines it on the page's `window` (the global object) in an isolated instance only. */
function standIns(): StandIns | undefined {
  return (globalThis as { __understudyStandIns?: StandIns }).__understudyStandIns;
}

async function answer(standIns: StandIns, kind: string, request: unknown): Promise<unknown> {
  try {
    return await standIns.answer(kind, request);
  } catch (raw) {
    // The plugin rejects with `{ code, message }`, as the endpoint's failures.
    const { code, message } = (typeof raw === "object" && raw !== null ? raw : {}) as {
      code?: unknown;
      message?: unknown;
    };
    throw new AppError(
      typeof code === "string" ? code : ERR_IPC_UNKNOWN,
      `${kind} stand-in: ${typeof message === "string" ? message : String(raw)}`,
    );
  }
}

/** The plugin's `open`: chosen paths, or `null` when the user cancels. */
export async function open<T extends OpenDialogOptions>(options: T): Promise<OpenDialogReturn<T>> {
  const stand = standIns();
  if (!stand) return openNative(options);
  const paths = (await answer(stand, "dialog.open", {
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
  const confirmed = await answer(stand, "dialog.message", {
    title: options.title,
    message,
    kind: options.kind ?? "info",
    buttons: [options.okLabel ?? "Yes", options.cancelLabel ?? "No"],
  });
  return confirmed === true;
}
