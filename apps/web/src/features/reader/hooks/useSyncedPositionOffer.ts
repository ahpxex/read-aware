import { useCallback, useEffect, useEffectEvent, useMemo, useState } from "react";
import { observeLibraryInvalidation } from "../../../domain/projection-invalidation";
import { readingRuntime } from "../../../domain/reading-runtime";
import { createLogger } from "../../../platform/logger";
import { getBookRecord, type LibraryBook, type ReaderProgress } from "../../library";
import type { ReadingCursor, TocEntry } from "../lib/reader-types";
import { readingTraces } from "../lib/reading-trace-runtime";
import {
  decideSyncedPosition,
  newerObservation,
  offerReached,
  readerPlace,
  storedObservation,
  syncedPlace,
  type SyncedPlace,
  type SyncedPositionOffer,
} from "../lib/synced-position";

const log = createLogger("synced-position");

/** What the reader shows while another device's newer place is on offer. */
export type SyncedPositionPrompt = {
  /** The place, as short as it can be named; null when it has no chapter or page to name. */
  place: SyncedPlace | null;
};

/** The reader's request to put itself at a recorded position (FoliateReaderView's `positionRestoreRequest`). */
export type PositionRestoreRequest = { progress: ReaderProgress; requestId: number };

/**
 * Another device's newer place in the open book, offered and never imposed
 * (lib/synced-position.ts). The book's stored position is read again whenever
 * the library changes — a sync pull, this device's own sessions closing — and
 * offered when it is newer than anything this reading has accounted for: the
 * place it opened at, its own page turns, and places offered or found here
 * before. One offer at a time, the latest; it goes when the reader takes it,
 * dismisses it, reads on to or past it, or closes the book.
 *
 * Taking it asks the reader to restore that place (`restoreRequest`), which
 * is the app moving the reader, not the reader observing a new position.
 */
export function useSyncedPositionOffer({
  book,
  cursor,
  toc,
  fixedLayout,
}: {
  /** The book the reader holds; its record when a reading starts is where that reading began. */
  book: LibraryBook;
  /** The reader's live position report, null before the first one. */
  cursor: ReadingCursor | null;
  toc: readonly TocEntry[];
  fixedLayout: boolean;
}): {
  prompt: SyncedPositionPrompt | null;
  go: () => void;
  dismiss: () => void;
  restoreRequest: PositionRestoreRequest | null;
} {
  const bookId = book.id;
  // Only while the book is being read: a reader standing by has no session.
  const [sessionId, setSessionId] = useState(() => readingSessionOf(bookId));
  useEffect(() => readingRuntime.observe(() => setSessionId(readingSessionOf(bookId))), [bookId]);

  const [held, setHeld] = useState<{ sessionId: string; offer: SyncedPositionOffer } | null>(null);
  const [request, setRequest] = useState<(PositionRestoreRequest & { sessionId: string }) | null>(null);

  const opening = useEffectEvent(() => ({ observed: storedObservation(book), progress: book.progress }));
  const placeNow = useEffectEvent((opened: ReaderProgress | null) => readerPlace(cursor, opened));
  useEffect(() => {
    if (!sessionId) return;
    const opened = opening();
    let known = opened.observed;
    const lifetime = new AbortController();
    const stop = observeLibraryInvalidation(async () => {
      let record: LibraryBook | null;
      try {
        record = await getBookRecord(bookId);
      } catch (error) {
        // Nothing waits on the offer: the reader stays where it is, and the
        // next change to the library reads the position again.
        log.warn("could not read the book's position to compare it with this reader's", error);
        return;
      }
      if (lifetime.signal.aborted || !record) return;
      known = newerObservation(known, readingTraces.lastObservation(bookId));
      const decision = decideSyncedPosition({
        stored: { progress: record.progress, observed: storedObservation(record) },
        known,
        here: placeNow(opened.progress),
      });
      if (decision.kind === "known") return;
      known = decision.observed;
      setHeld(decision.kind === "offer" ? { sessionId, offer: decision.offer } : null);
    }, lifetime.signal);
    return () => {
      lifetime.abort();
      stop();
    };
  }, [bookId, sessionId]);

  const offer = held && held.sessionId === sessionId ? held.offer : null;
  // Reading on to the place, or across it, leaves nothing to go to.
  useEffect(() => {
    if (offer && offerReached(offer, readerPlace(cursor, null))) setHeld(null);
  }, [cursor, offer]);

  const go = useCallback(() => {
    if (!offer || !sessionId) return;
    setHeld(null);
    setRequest((previous) => ({ sessionId, progress: offer.progress, requestId: (previous?.requestId ?? 0) + 1 }));
  }, [offer, sessionId]);
  const dismiss = useCallback(() => setHeld(null), []);

  const prompt = useMemo(
    () => (offer ? { place: syncedPlace(offer.progress, toc, fixedLayout) } : null),
    [offer, toc, fixedLayout],
  );
  const restoreRequest = useMemo(
    () =>
      request && request.sessionId === sessionId ? { progress: request.progress, requestId: request.requestId } : null,
    [request, sessionId],
  );
  return { prompt, go, dismiss, restoreRequest };
}

function readingSessionOf(bookId: string): string | null {
  const session = readingRuntime.snapshot();
  return session.bookId === bookId ? session.sessionId : null;
}
