/**
 * Keeping a book another device removed while it was open here.
 *
 * The reader goes on showing a book whose removal arrives with a sync (its
 * file stays on this device until the next start releases it), and the
 * reader may keep it. Keeping is a `book.restored` event, minted here and
 * committed by its own native command, which replays the projections from
 * the removal it voids: the book comes back with everything it held, on this
 * device now and on the others as the event reaches them
 * (`crates/store/src/storage/book_restore.rs`).
 */
import { AppError, type BookRemoval, type BookRestoreReceipt } from "@read-aware/core";
import type { DomainActor } from "../platform/domain-actor";
import { runDomainWrite } from "../platform/domain-write-gate";
import { invoke } from "../platform/ipc";
import { isTauri } from "../platform/environment";
import { broadcastDomainEventDrafts, dispatchMinted, type DomainEventDraft } from "../platform/domain-events";
import { emitAppEvent } from "../platform/app-events";

function validate(bookId: string) {
  if (typeof bookId !== "string" || !bookId.trim() || bookId.length > 256)
    throw new AppError("ui/invalid-target", "Invalid book ID");
  if (!isTauri()) throw new AppError("ui/unavailable", "Keeping a removed book requires desktop storage");
}

/** The removal that took `bookId` out of the library, while it is out; null for a book in the library. */
export async function getBookRemoval(bookId: string): Promise<BookRemoval | null> {
  validate(bookId);
  return invoke<BookRemoval | null>("library_book_removal", { bookId });
}

/**
 * Keep a removed book: it comes back on every device, with its annotations,
 * bookmarks and the rest of what it held. A book already back (another device
 * kept it first) is left as it is.
 */
export async function keepRemovedBook(bookId: string, origin: DomainActor): Promise<BookRestoreReceipt> {
  validate(bookId);
  const drafts: DomainEventDraft[] = [{ type: "book.restored", origin, payload: { bookId } }];
  return runDomainWrite(async () => {
    const receipt = await dispatchMinted(drafts, ([event]) =>
      invoke<BookRestoreReceipt>("library_restore_book", { bookId, event }),
    );
    // Observers of the book's marks, bookmarks and reminders re-read, and the
    // sync scheduler pushes the new event.
    if (receipt.restored) broadcastDomainEventDrafts(drafts);
    emitAppEvent("library-changed", {}, origin);
    return receipt;
  });
}
