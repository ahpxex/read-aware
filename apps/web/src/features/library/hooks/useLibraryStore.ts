import { useCallback, useEffect, useRef } from "react";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import {
  actorFromEvent,
  causalActor,
  ObservationCauses,
  stampEventCause,
  type DomainActor,
} from "@/platform/domain-actor";
import { onAppEvent } from "@/platform/app-events";
import { createLogger } from "@/platform/logger";
import { scheduleCatchUpEnrichment, scheduleMetadataBackfill } from "../lib/book-enrichment";
import { getBookRecords, listCollections, listLibraryBooks } from "../lib/library-db";
import { createProgressPatch } from "../lib/library-progress";
import type { BookProgress, LibraryBook } from "../lib/library-types";
import {
  libraryBooksAtom,
  libraryCollectionsAtom,
  libraryLoadFailureAtom,
  libraryReadyAtom,
  patchBook,
  removeBooks,
  upsertBook,
  upsertBooks,
} from "../state/library-store";

const log = createLogger("library");

type LibraryStoreOptions = {
  reportError: (error: unknown) => void;
};

/**
 * Loads the shelf and keeps it current:
 * - a full reload at mount and on `library-changed` (sync pulls, plugin
 *   imports, merges — anything that rewrote rows wholesale);
 * - a refresh of the named rows on `book-changed` (a command edited them, a
 *   cover landed, the engine job filled metadata), so a tile repaints without
 *   re-reading the library; the collections alone on `collections-changed`;
 * - removal on `book-removed` from any path.
 *
 * Every load also queues engine jobs for books with an open question (no
 * cover verdict, PDF metadata never filled), which is how legacy and
 * interrupted imports catch up without the user opening them.
 *
 * The shelf is ready once a read succeeded. Until then a failed read is the
 * shelf's state (`loadFailure`, shown in its place with `retryLoad`), never an
 * empty library; once it has been read, a failed reload keeps what it shows
 * and is reported.
 */
export function useLibraryStore({ reportError }: LibraryStoreOptions) {
  const books = useAtomValue(libraryBooksAtom);
  const collections = useAtomValue(libraryCollectionsAtom);
  const libraryReady = useAtomValue(libraryReadyAtom);
  const loadFailure = useAtomValue(libraryLoadFailureAtom);
  const setBooks = useSetAtom(libraryBooksAtom);
  const setCollections = useSetAtom(libraryCollectionsAtom);
  const setLibraryReady = useSetAtom(libraryReadyAtom);
  const setLoadFailure = useSetAtom(libraryLoadFailureAtom);
  // Read inside the serialized loop, where a render's value would be stale.
  const atoms = useStore();

  const reads = useRef({
    causes: new ObservationCauses(),
    needsFull: false,
    full: false,
    collections: false,
    ids: new Set<string>(),
    running: null as Promise<void> | null,
  });
  const mounted = useRef(true);
  // Reads run one after the other. What is asked for during a read is the
  // next one's work, so a steady stream of changes never keeps the shelf from
  // being published: the read under way is still a true past state, except for
  // the books named meanwhile, which keep what they show until their own read.
  const refresh = useCallback(
    (what: { bookId: string } | "library" | "collections", origin: DomainActor): Promise<void> => {
      const queue = reads.current;
      queue.causes.add(stampEventCause({}, causalActor(origin)));
      if (what === "library" || queue.needsFull) queue.full = true;
      else if (what === "collections") queue.collections = true;
      else queue.ids.add(what.bookId);
      if (queue.running) return queue.running;
      queue.running = (async () => {
        // A command that changes several books names them one after the other.
        await Promise.resolve();
        while (mounted.current && (queue.full || queue.collections || queue.ids.size)) {
          const { full, causes } = queue;
          const ids = [...queue.ids];
          const collections = full || queue.collections;
          queue.full = false;
          queue.collections = false;
          queue.needsFull = false;
          queue.ids.clear();
          queue.causes = new ObservationCauses();
          try {
            const [loadedBooks, loadedCollections] = await Promise.all([
              full ? listLibraryBooks() : getBookRecords(ids),
              collections ? listCollections() : null,
            ]);
            if (!mounted.current) return;
            // The whole library changed meanwhile: this read is out of date throughout.
            if (queue.full) {
              queue.causes.add(causes.take({}));
              continue;
            }
            const source = actorFromEvent(causes.take({}));
            const again = queue.ids;
            if (full) {
              setBooks((current) => {
                if (again.size === 0) return loadedBooks;
                const shown = current.filter((book) => again.has(book.id));
                return upsertBooks(
                  loadedBooks.filter((book) => !again.has(book.id) || shown.some(({ id }) => id === book.id)),
                  shown,
                );
              }, source);
            } else if (ids.length > 0) {
              const read = new Set(loadedBooks.map((book) => book.id));
              setBooks(
                (current) =>
                  upsertBooks(
                    removeBooks(
                      current,
                      ids.filter((id) => !read.has(id) && !again.has(id)),
                    ),
                    loadedBooks.filter((book) => !again.has(book.id)),
                  ),
                source,
              );
            }
            if (loadedCollections && !queue.collections) setCollections(loadedCollections, source);
            if (full) {
              setLoadFailure(null);
              setLibraryReady(true);
              scheduleCatchUpEnrichment(loadedBooks);
              scheduleMetadataBackfill().catch((error: unknown) =>
                log.warn("Unable to schedule metadata extraction", error),
              );
            }
          } catch (error) {
            if (!mounted.current) return;
            const superseded = queue.full;
            // The causes stay pending for the next read, which is a full one, without a retry loop.
            queue.causes.add(causes.take({}));
            if (superseded) continue;
            queue.needsFull = true;
            if (atoms.get(libraryReadyAtom)) reportError(error);
            else {
              // Nothing read yet: the failure is what the shelf shows, and
              // the full read that retrying makes covers any book asked for.
              log.error("Reading the library failed", error);
              queue.ids.clear();
              setLoadFailure({ error });
            }
          }
        }
      })().finally(() => {
        queue.running = null;
      });
      return queue.running;
    },
    [atoms, reportError, setBooks, setCollections, setLibraryReady, setLoadFailure],
  );
  const loadLibrary = useCallback((origin: DomainActor = "system") => refresh("library", origin), [refresh]);
  const refreshBook = useCallback(
    (bookId: string, origin: DomainActor = "system") => refresh({ bookId }, origin),
    [refresh],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  useEffect(() => onAppEvent("library-changed", (event) => void loadLibrary(actorFromEvent(event))), [loadLibrary]);
  useEffect(
    () => onAppEvent("collections-changed", (event) => void refresh("collections", actorFromEvent(event))),
    [refresh],
  );
  useEffect(
    () => onAppEvent("book-changed", (event) => void refreshBook(event.bookId, actorFromEvent(event))),
    [refreshBook],
  );
  useEffect(
    () =>
      onAppEvent("book-removed", (event) => {
        const source = actorFromEvent(event);
        setBooks((current) => removeBooks(current, [event.bookId]), source);
        // A read under way may still hold the row.
        if (reads.current.running) void refreshBook(event.bookId, source);
      }),
    [setBooks, refreshBook],
  );

  const replaceBookInState = useCallback(
    (nextBook: LibraryBook) => setBooks((current) => upsertBook(current, nextBook)),
    [setBooks],
  );

  const applyOptimisticProgress = useCallback(
    (bookId: string, progress: BookProgress) => {
      const timestamp = new Date().toISOString();
      setBooks((current) => patchBook(current, bookId, (book) => createProgressPatch(book, progress, timestamp)));
    },
    [setBooks],
  );

  const retryLoad = useCallback(() => void loadLibrary("user"), [loadLibrary]);

  return {
    books,
    collections,
    libraryReady,
    loadFailure,
    retryLoad,
    loadLibrary,
    refreshBook,
    replaceBookInState,
    applyOptimisticProgress,
  };
}
