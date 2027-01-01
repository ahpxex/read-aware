import type {
  ReadingLocation,
  ReadingNavigationReceipt,
  ReadingPlaybackSnapshot,
  ReadingModeSnapshot,
} from "@read-aware/core";
import type { ReaderPort } from "../ports";
import {
  AppError,
  normalizeBookRangeQuery,
  type ReadingSelectionSnapshot,
  type ReadingSessionGuard,
} from "@read-aware/core";

export type ReaderRequest = {
  type: "open" | "goTo" | "back" | "forward" | "step" | "close" | "reload";
  bookId?: string;
  anchor?: string;
  chapterHref?: string;
  direction?: string;
};

/** The port, and the one thing the reader does by hand that tests need: selecting text. */
export type MemoryReader = ReaderPort & {
  selectRange(range: import("@read-aware/core").BookTextRange): Promise<void>;
};

/** Port fixture only; physical renderer behavior is tested in the host controller suite. */
export function createMemoryReader(
  initialBookId: string | undefined,
  requests: ReaderRequest[],
  contentVersion: (bookId: string) => Promise<string> = async () => "fixture",
  /** The text a range selects, as a reader showing the book would know it. */
  selectedText?: (range: import("@read-aware/core").BookTextRange) => Promise<string>,
): MemoryReader {
  const playback: ReadingPlaybackSnapshot = {
    status: "unavailable",
    unavailableReason: "no-voice",
    backend: null,
    fallback: false,
    owner: null,
    cfiRange: null,
  };
  const mode: ReadingModeSnapshot = {
    status: "unavailable",
    unavailableReason: "no-provider",
    requestedActive: false,
    modeKey: null,
    label: null,
    availableModes: [],
    unitId: null,
    units: [],
    progress: null,
    cfiRange: null,
    position: null,
  };
  let revision = 0;
  let selection: ReadingSelectionSnapshot | null = null;
  let location: ReadingLocation | null = initialBookId
    ? { bookId: initialBookId, contentVersion: "fixture", fraction: 0 }
    : null;
  const initialLocation = location;
  const initialized = initialLocation
    ? contentVersion(initialLocation.bookId).then((version) => {
        if (location === initialLocation) location.contentVersion = version;
      })
    : Promise.resolve();
  const receipt = (): ReadingNavigationReceipt => {
    if (!location) throw new Error("No active fixture reader");
    revision++;
    selection = null;
    return { status: "completed", sessionId: "fixture", location: { ...location } };
  };
  const checkSession = (signal?: AbortSignal, guard?: ReadingSessionGuard) => {
    signal?.throwIfAborted();
    if (!location) throw new AppError("reader/unavailable", "No active fixture reader");
    if (
      (guard?.sessionId !== undefined && guard.sessionId !== "fixture") ||
      (guard?.bookId !== undefined && guard.bookId !== location.bookId)
    )
      throw new AppError("reader/superseded", "Fixture session changed");
  };
  return {
    selectRange: async (input) => {
      await initialized;
      const range = normalizeBookRangeQuery({ range: input }).range;
      checkSession();
      if (range.bookId !== location!.bookId) throw new AppError("reader/out-of-scope", "Open the fixture book first");
      if (range.contentVersion !== location!.contentVersion)
        throw new AppError("reader/stale-location", "Fixture content changed");
      // A range this book cannot read back still selects: the fixture has no text to show for it.
      const text =
        range.textQuote?.exact ?? (await selectedText?.(range).catch(() => undefined)) ?? "Fixture selection";
      selection = { id: crypto.randomUUID(), text, textLength: text.length, range };
      location = range;
      revision++;
    },
    getSession: async () => {
      await initialized;
      return {
        revision,
        sessionId: location ? "fixture" : null,
        bookId: location?.bookId ?? null,
        status: location ? "ready" : "idle",
        location,
        visibleText: "",
        selection: structuredClone(selection),
        history: { canGoBack: false, canGoForward: false },
        playback,
        mode,
        controls: location ? { visible: false } : null,
        pagination: null,
      };
    },
    configureMode: async (input) => {
      if (input.active) throw new Error("Fixture has no reader-mode provider");
      return { status: "completed", sessionId: "fixture", mode };
    },
    returnToMode: async () => {
      throw new Error("Fixture has no reader-mode position");
    },
    stepMode: async () => {
      throw new Error("Fixture has no reader-mode units");
    },
    controlPlayback: async (action) => {
      if (action === "start") throw new Error("Fixture has no audio backend");
      return { status: "completed", sessionId: "fixture", playback };
    },
    openBook: async (bookId) => {
      requests.push({ type: "open", bookId });
      location = { bookId, contentVersion: await contentVersion(bookId), fraction: 0 };
      return receipt();
    },
    goTo: async (target) => {
      requests.push({ type: "goTo", bookId: target.bookId, anchor: target.cfi, chapterHref: target.href });
      const bookId = target.bookId ?? location?.bookId;
      if (!bookId) throw new Error("No active fixture reader");
      location = { ...target, bookId, contentVersion: target.contentVersion ?? (await contentVersion(bookId)) };
      return receipt();
    },
    step: async (direction) => {
      requests.push({ type: "step", direction });
      return receipt();
    },
    reload: async (signal, guard) => {
      checkSession(signal, guard);
      requests.push({ type: "reload" });
      location = { bookId: location!.bookId, contentVersion: await contentVersion(location!.bookId), fraction: 0 };
      return receipt();
    },
    back: async () => {
      throw new Error("No fixture navigation history");
    },
    forward: async () => {
      throw new Error("No fixture navigation history");
    },
    close: async () => {
      requests.push({ type: "close" });
      location = null;
      selection = null;
      revision++;
    },
  };
}
