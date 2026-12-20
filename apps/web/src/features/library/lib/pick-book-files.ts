import { awaitParkedPick } from "../../../platform/android-parked-pick";
import { invoke } from "../../../platform/ipc";
import { open } from "../../../platform/native-dialog";
import type { TFunction } from "i18next";
import { isAndroid, isMacOS, isTauri } from "../../../platform/environment";
import { createLogger } from "../../../platform/logger";
import type { BookImportSource } from "./library-types";

const log = createLogger("library-import");

type AndroidBookPickBridge = {
  startBookPick?: (generation: number) => void;
  takeBookPickResult?: () => string | null;
  // Parked resource and font pickers on the same MainActivity JS bridge.
  startResourcePick?: (generation: number, multiple: boolean) => void;
  takeResourcePickResult?: () => string | null;
  startFontPick?: (generation: number) => void;
  takeFontPickResult?: () => string | null;
};

declare global {
  interface Window {
    ReadAwareAndroid?: AndroidBookPickBridge;
  }
}

/**
 * Candidate suffixes shared by the native dialog and web input fallback.
 * OS filters match the final suffix, so ZIP is needed to select `.fb2.zip`.
 * Selection is not format validation: import still detects/parses the source.
 */
export const BOOK_FILE_EXTENSIONS = [
  "epub",
  "mobi",
  "prc",
  "azw3",
  "azw",
  "kf8",
  "fb2",
  "fbz",
  "zip",
  "cbz",
  "cbr",
  "cb7",
  "cbt",
  "txt",
  "text",
  "html",
  "htm",
  "xhtml",
  "md",
  "markdown",
  "docx",
  "odt",
  "rtf",
  "pdf",
] as const;

/** `accept` attribute for the hidden file input used outside the desktop app. */
export const BOOK_FILE_ACCEPT = [
  ...BOOK_FILE_EXTENSIONS.map((ext) => `.${ext}`),
  "application/epub+zip",
  "application/pdf",
  "application/x-fictionbook+xml",
  "application/vnd.comicbook+zip",
  "application/vnd.comicbook-rar",
  "application/x-cb7",
  "application/x-cbt",
  "text/plain",
  "text/html",
  "text/markdown",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.oasis.opendocument.text",
  "application/rtf",
  "text/rtf",
].join(",");

/**
 * Whether the native OS file dialog is available. The Tauri webview ignores the
 * HTML `accept` filter, so on desktop we drive the native dialog instead.
 */
export function canUseNativeFilePicker(): boolean {
  return isTauri();
}

export function fileNameFromPath(path: string): string {
  const segments = path.split(/[\\/]/);
  return segments[segments.length - 1] || path;
}

function getAndroidBookPickBridge(): AndroidBookPickBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = window.ReadAwareAndroid;
  return bridge?.startBookPick && bridge.takeBookPickResult ? bridge : null;
}

async function startBookPickAndroid(generation: number): Promise<void> {
  const bridge = getAndroidBookPickBridge();
  if (bridge) {
    bridge.startBookPick?.(generation);
    return;
  }
  await invoke("book_pick_start", { generation });
}

async function pollBookPickAndroid(): Promise<string | null> {
  const bridge = getAndroidBookPickBridge();
  if (bridge) return bridge.takeBookPickResult?.() ?? null;
  return await invoke<string | null>("book_pick_poll");
}

type AndroidBookPick = {
  uri: string;
  /** Display name from the content provider; null when it would not say. */
  name: string | null;
  /** Byte size from the content provider; null when unknown. */
  size: number | null;
};

/** One parked line: "<uri>\t<name>\t<size>", or a bare URI from older shells. */
function parseParkedPick(line: string): AndroidBookPick {
  const [uri, name, size] = line.split("\t");
  const parsedSize = size == null ? Number.NaN : Number(size);
  return {
    uri: uri || line,
    name: name || null,
    size: Number.isFinite(parsedSize) && parsedSize >= 0 ? parsedSize : null,
  };
}

/**
 * Android book picking WITHOUT tauri-plugin-dialog. MainActivity parks the
 * result natively — content URIs plus provider-resolved display names and
 * sizes — and this loop polls it. Prefer the direct Android JS bridge: it
 * avoids the Rust→JNI hop for opening the picker, while preserving the Tauri
 * invoke fallback for older shells. Resolves to `null` on cancel.
 */
async function pickBooksAndroid(): Promise<AndroidBookPick[] | null> {
  const lines = await awaitParkedPick({ start: startBookPickAndroid, take: pollBookPickAndroid });
  return lines.length > 0 ? lines.map(parseParkedPick) : null;
}

type NativeBookPick = {
  path: string;
  name: string;
  size: number;
};

/**
 * Pre-warm the reusable macOS `NSOpenPanel` once the shelf has mounted and the
 * app is idle (`app-warmup.ts`), moving the cold XPC spawn off the first click.
 */
export async function warmupBookPickerNative(): Promise<void> {
  if (!isTauri() || !isMacOS()) return;
  try {
    await invoke("book_picker_warmup");
  } catch (error) {
    log.warn("Could not warm up the native file picker", error);
  }
}

/**
 * macOS presents the reusable book/folder picker as a standalone `NSOpenPanel`
 * rather than a window sheet, so clicking the main window can tuck it behind.
 * Re-triggering Import (or a bulk export's folder choice) brings that live
 * panel forward instead of appearing dead.
 */
export async function focusBookPickerNative(): Promise<void> {
  if (!isTauri() || !isMacOS()) return;
  try {
    await invoke("book_picker_focus");
  } catch (error) {
    log.warn("Could not focus the open file picker", error);
  }
}

/**
 * Open the native OS file dialog with a real "Books" format filter. Every
 * platform returns lightweight path descriptors — Rust copies and extracts
 * from the path directly (`native_path::materialize` resolves Android
 * `content://` URIs), so book bytes never cross the IPC bridge at import.
 *
 * - Android routes around `tauri-plugin-dialog` via park-and-poll (see `pickBooksAndroid`).
 * - macOS routes through `book_files_pick` (`mac_open_panel.rs`), which reuses
 *   an idle-warmed `NSOpenPanel` via `beginWithCompletionHandler:` instead of a
 *   blocking sheet transition, and returns sizes in the same IPC round-trip.
 */
export async function pickBookFilesNative(t: TFunction<"shelf">): Promise<BookImportSource[]> {
  if (isAndroid()) {
    const picks = await pickBooksAndroid();
    if (picks == null) return [];
    return Promise.all(
      picks.map(async (pick) => ({
        kind: "native-path" as const,
        path: pick.uri,
        name: pick.name || fileNameFromPath(pick.uri),
        size: pick.size ?? (await invoke<number>("book_file_size", { path: pick.uri })),
      })),
    );
  }

  if (isMacOS()) {
    const picks = await invoke<NativeBookPick[] | null>("book_files_pick", {
      title: t("importDialog.title"),
      extensions: [...BOOK_FILE_EXTENSIONS],
    });
    if (picks == null) return [];
    return picks.map((pick) => ({
      kind: "native-path" as const,
      path: pick.path,
      name: pick.name || fileNameFromPath(pick.path),
      size: pick.size,
    }));
  }

  const selection = await open({
    multiple: true,
    title: t("importDialog.title"),
    filters: [{ name: t("importDialog.filterName"), extensions: [...BOOK_FILE_EXTENSIONS] }],
  });
  if (selection == null) return [];
  const paths = Array.isArray(selection) ? selection : [selection];
  return Promise.all(
    paths.map(async (path) => ({
      kind: "native-path" as const,
      path,
      name: fileNameFromPath(path),
      size: await invoke<number>("book_file_size", { path }),
    })),
  );
}
