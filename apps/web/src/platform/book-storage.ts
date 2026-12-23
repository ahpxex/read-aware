import { listen } from "@tauri-apps/api/event";
import { emitAppEvent } from "./app-events";
import { isMobileOS, isTauri } from "./environment";
import { invoke } from "./ipc";

/** The native event name (`book_storage::EVENT`): the state is worth reading again. */
export const BOOK_STORAGE_CHANGED = "book-storage-changed";

/** Where this device's book files are (`BookStorageStatus` in crates/store). */
export type BookStorageLocation = {
  /** The folder the reader chose; null while books are in the data folder. */
  folder: string | null;
  reachable: boolean;
  books: number;
  bytes: number;
  /** Files still to be moved to the current location. */
  waitingBooks: number;
  waitingBytes: number;
  /** Files in a folder that cannot be reached, and one such folder. */
  unreachableBooks: number;
  unreachableFolder: string | null;
  paused: boolean;
};

export type BookStorage = {
  location: BookStorageLocation;
  moving: boolean;
  /** Bytes copied of the book being moved. */
  copiedBytes: number;
  /** The error code of what stopped the last move. */
  problem: string | null;
};

/**
 * Where book files are kept on this device. The folder itself comes only from
 * the native dialog the shell opens; the webview never names a path.
 */
export const nativeBookStorage = {
  /** A phone keeps its library in the app's sandbox; a browser has none. */
  supported: () => isTauri() && !isMobileOS(),
  read: () => invoke<BookStorage>("book_storage_read"),
  /** Null when the reader closes the dialog. */
  choose: (title: string) => invoke<BookStorage | null>("book_storage_choose", { title }),
  useLibrary: () => invoke<BookStorage>("book_storage_use_library"),
  pause: (paused: boolean) => invoke<BookStorage>("book_storage_pause", { paused }),
  async giveUp(): Promise<BookStorage> {
    const state = await invoke<BookStorage>("book_storage_give_up");
    // Books that had a file here no longer do.
    emitAppEvent("library-changed", {});
    return state;
  },
  reveal: () => invoke<void>("book_storage_reveal"),
  watch: (handler: () => void) => listen(BOOK_STORAGE_CHANGED, handler),
};
