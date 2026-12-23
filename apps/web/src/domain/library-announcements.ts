import { emitAppEvent } from "@/platform/app-events";
import type { DomainActor } from "@/platform/domain-actor";

/** Up to this many changed books are read again one by one; more are read with the whole library. */
const NAMED_BOOKS = 100;

/**
 * Tell the app which books a command changed. The shelf reads those rows
 * again, not the whole library, which for thousands of books is megabytes.
 */
export function announceBooksChanged(bookIds: Iterable<string>, actor: DomainActor): void {
  const ids = new Set(bookIds);
  if (ids.size > NAMED_BOOKS) announceLibraryChanged(actor);
  else for (const bookId of ids) emitAppEvent("book-changed", { bookId }, actor);
}

/** The collections themselves changed (made, renamed, opened), and no book did. */
export const announceCollectionsChanged = (actor: DomainActor): void => emitAppEvent("collections-changed", {}, actor);

/** More changed than can be named: everything about the library is read again. */
export const announceLibraryChanged = (actor: DomainActor): void => emitAppEvent("library-changed", {}, actor);
