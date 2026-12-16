import { atom } from "jotai";
import { causalActor, stampEventCause, type DomainActor } from "../../../platform/domain-actor";
import { afterLocalKVWrites, localKV, onLocalKVChange } from "../../../platform/local-store";

/**
 * Which side docks the reader pinned beside the page. A dock floats over the
 * page by default and shows with the chrome; a pinned one takes its width from
 * the page and stays on screen while the chrome comes and goes (see
 * `reserveReaderDocks`). Each side keeps its own choice. A layout preference
 * like the dock widths: global, device-local, and kept across books.
 */
export type ReaderDockPins = { left: boolean; right: boolean };
export type ReaderDockSide = keyof ReaderDockPins;

const STORAGE_KEY = "read-aware-reader-dock-pins";

const UNPINNED: ReaderDockPins = Object.freeze({ left: false, right: false });

export function readReaderDockPins(origin?: DomainActor, raw?: string | null): ReaderDockPins {
  return stampEventCause(parseReaderDockPins(raw), origin);
}

function parseReaderDockPins(raw?: string | null): ReaderDockPins {
  try {
    if (raw === undefined) raw = localKV.getItem(STORAGE_KEY);
    if (!raw) return { ...UNPINNED };
    const parsed = JSON.parse(raw) as Partial<Record<ReaderDockSide, unknown>> | null;
    return { left: parsed?.left === true, right: parsed?.right === true };
  } catch {
    // A malformed value leaves both docks floating, the default.
    return { ...UNPINNED };
  }
}

export function setReaderDockPinned(
  side: ReaderDockSide,
  pinned: boolean,
  origin: DomainActor = "user",
): Promise<void> {
  origin = causalActor(origin);
  return afterLocalKVWrites(() =>
    localKV.setItemAsync(STORAGE_KEY, JSON.stringify({ ...readReaderDockPins(), [side]: pinned }), origin),
  );
}

/** The stored pins, seeded synchronously so a book reopening with a pinned dock
 * lays out once, at its final width. */
export const readerDockPinsAtom = atom<ReaderDockPins>(readReaderDockPins());
readerDockPinsAtom.onMount = (set) => {
  set(readReaderDockPins());
  return onLocalKVChange((key, value, origin) => {
    if (key === STORAGE_KEY) set(readReaderDockPins(origin, value));
  });
};
