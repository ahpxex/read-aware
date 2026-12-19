/**
 * Bookmark the open book and go to places in it — the reader's side of the
 * library bookmarks domain (domain/bookmarks.ts). One entry point for the
 * contents panel, the reader shortcut and the search results.
 */
import { AppError, bookmarkTargetFrom, type Bookmark, type ReadingTarget } from "@read-aware/core";
import type { DomainActor } from "../../../platform/domain-actor";
import { readingRuntime } from "../../../domain/reading-runtime";
import { createBookmark } from "../../../domain/bookmarks";
import { createLibraryDomain } from "../../../domain/library";

/**
 * Bookmarks the reader's place, named after the contents entry the place
 * begins in (`chapterLabel` gives an entry's title) or the book's title.
 * Not the entry the page ends in: a section starting lower on the page would
 * name a bookmark that opens above it, and the name followed whatever layout
 * the page had, such as one in a fallback font a moment before the book's
 * font arrived.
 */
export async function bookmarkReadingPosition(
  chapterLabel?: (href: string) => string | undefined,
  origin: DomainActor = "user",
): Promise<Bookmark> {
  const session = readingRuntime.snapshot();
  if (session.status !== "ready" || !session.bookId || !session.location)
    throw new AppError("reader/no-session", "Open a book before adding a bookmark");
  const location = session.location;
  const chapterHref = location.startHref ?? location.href;
  const name = chapterHref ? chapterLabel?.(chapterHref) : undefined;
  const fallback = async () =>
    (await createLibraryDomain(origin).queries.books.get(session.bookId!))?.title.trim().slice(0, 120) ||
    session.bookId!;
  return createBookmark(
    {
      bookId: session.bookId,
      name: name?.trim().slice(0, 120) || (await fallback()),
      kind: "location",
      target: bookmarkTargetFrom(location, "location"),
      ...(chapterHref ? { chapterHref } : {}),
    },
    { origin },
  );
}

/** A jump inside the open book (recorded in its back/forward history). */
export async function goToReadingTarget(target: ReadingTarget, origin: DomainActor = "user"): Promise<void> {
  await readingRuntime.navigate(target, undefined, origin);
}
