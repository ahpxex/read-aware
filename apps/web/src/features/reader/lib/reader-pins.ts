import { atom } from "jotai";
import { causalActor, stampEventCause, type DomainActor } from "../../../platform/domain-actor";
import { afterLocalKVWrites, localKV, onLocalKVChange } from "../../../platform/local-store";

/**
 * What the reader pinned in place of the chrome that comes and goes. Off a
 * phone, the top bar and the side docks show with the chrome by default and
 * hide when reading resumes; a pinned one stays on screen and takes its room
 * from the page instead of covering it:
 * - `header`: the top bar; the page starts below it.
 * - `left` / `right`: the contents/notes dock and the AI chat dock, beside the
 *   page while the window has room (see `reserveReaderDocks`).
 * Each is its own choice. A layout preference like the dock widths: global,
 * device-local (not in the roaming allowlist), and kept across books.
 */
export type ReaderPins = { header: boolean; left: boolean; right: boolean };
export type ReaderPinTarget = keyof ReaderPins;
/** The pins that place a side dock. */
export type ReaderDockPins = Pick<ReaderPins, "left" | "right">;

const STORAGE_KEY = "read-aware-reader-pins";

const UNPINNED: ReaderPins = Object.freeze({ header: false, left: false, right: false });

export function readReaderPins(origin?: DomainActor, raw?: string | null): ReaderPins {
  return stampEventCause(parseReaderPins(raw), origin);
}

function parseReaderPins(raw?: string | null): ReaderPins {
  try {
    if (raw === undefined) raw = localKV.getItem(STORAGE_KEY);
    if (!raw) return { ...UNPINNED };
    const parsed = JSON.parse(raw) as Partial<Record<ReaderPinTarget, unknown>> | null;
    return { header: parsed?.header === true, left: parsed?.left === true, right: parsed?.right === true };
  } catch {
    // A malformed value leaves everything unpinned, the default.
    return { ...UNPINNED };
  }
}

export function setReaderPinned(target: ReaderPinTarget, pinned: boolean, origin: DomainActor = "user"): Promise<void> {
  origin = causalActor(origin);
  return afterLocalKVWrites(() =>
    localKV.setItemAsync(STORAGE_KEY, JSON.stringify({ ...readReaderPins(), [target]: pinned }), origin),
  );
}

/** The stored pins, seeded synchronously so a book reopening with something
 * pinned lays out once, at its final size. */
export const readerPinsAtom = atom<ReaderPins>(readReaderPins());
readerPinsAtom.onMount = (set) => {
  set(readReaderPins());
  return onLocalKVChange((key, value, origin) => {
    if (key === STORAGE_KEY) set(readReaderPins(origin, value));
  });
};
