/**
 * A book gone from the library, while it is gone: what a reader still showing
 * it is told (`library_book_removal`).
 */
export type BookRemoval = {
  bookId: string;
  /** When the removal was made. */
  removedAt: string;
  /** Another device removed it, not this one (nor the `ra` CLI on it). */
  removedElsewhere: boolean;
};

/**
 * What keeping a removed book did (`library_restore_book`): false when there
 * was nothing to keep, the book being in the library again already.
 */
export type BookRestoreReceipt = { restored: boolean };
