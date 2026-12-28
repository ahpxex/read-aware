/**
 * The store's side of marking a passage: it keeps what the reader commits and
 * reads it back, so the page draws the marks as it does over the desktop
 * store. Which marks exist is the test's to say; how they are drawn, hit and
 * changed is the reader's.
 */
import { storeKeepsAnnotations, type StoredRow } from "@tests/helpers/annotation-store";
import type { NativeShell } from "@tests/helpers/native-shell";
import { MARKED_SENTENCE, NOVEL_CHAPTERS } from "./books";

/** Where `MARKED_SENTENCE` is in the novel. */
export const MARKED_CFI = "epubcfi(/6/2!/4/4[opening],/1:0,/1:16)";

/** A mark on the novel's marked sentence; `bookId` is filled in by the store. */
export const mark = (patch: Partial<StoredRow> & Pick<StoredRow, "id" | "type">): StoredRow =>
  ({
    bookId: "",
    text: MARKED_SENTENCE,
    cfiRange: MARKED_CFI,
    chapterHref: NOVEL_CHAPTERS.one.href,
    createdAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T10:00:00.000Z",
    revision: `ann1:${"0".repeat(63)}1`,
    ...(patch.type === "highlight" ? { color: "yellow", style: "highlight" } : { content: "A note" }),
    ...patch,
  }) as StoredRow;

/** The store with `stored` marks on whichever book is open. */
export function storeKeepsMarks(native: NativeShell, stored: StoredRow[] = []) {
  const store = storeKeepsAnnotations(native, stored);
  // `mark` leaves the book to be filled in: the suite learns its id as it opens.
  native.answer("annotations_list", ({ bookId }: { bookId: string | null }) =>
    store.rows().map((row) => ({ ...row, bookId: bookId ?? row.bookId })),
  );
  return store;
}
