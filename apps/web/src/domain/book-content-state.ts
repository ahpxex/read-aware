import { AppError, type BookContentState } from "@read-aware/core";
import { getBookRecord } from "../features/library/lib/library-db";
import { getVirtualBookBinding, resolveContentProvider } from "../features/plugins/lib/virtual-books";
import { virtualSourceRevision } from "../features/library/lib/content-invalidation";
import { getDesktopBlobInfo } from "../platform/blob-store";
import { isTauri } from "../platform/environment";
import { afterLocalKVWrites } from "../platform/local-store";

function validate(bookId: string) {
  if (typeof bookId !== "string" || !bookId.trim() || bookId.length > 256)
    throw new AppError("ui/invalid-target", "Invalid book ID");
}

export async function getBookContentState(bookId: string, signal?: AbortSignal): Promise<BookContentState> {
  validate(bookId);
  signal?.throwIfAborted();
  if (!isTauri()) throw new AppError("ui/unavailable", "Content state requires the desktop app");
  const book = await getBookRecord(bookId);
  if (!book) throw new AppError("library/book-not-found", "Book is not in the library");
  if (book.format === "virtual") {
    return afterLocalKVWrites(() => {
      signal?.throwIfAborted();
      const binding = getVirtualBookBinding(bookId);
      const provider = binding ? resolveContentProvider(binding) : null;
      return {
        bookId,
        source: "virtual",
        availability: !binding ? "missing" : provider ? "provider-registered" : "provider-unavailable",
        sourceRevision: virtualSourceRevision(bookId, provider, binding?.key ?? ""),
        contentVersion: null,
      };
    });
  }
  const info = await getDesktopBlobInfo(`bookfile:${bookId}`);
  signal?.throwIfAborted();
  const contentVersion = info?.sha256 ? `sha256:${info.sha256}` : null;
  return {
    bookId,
    source: "file",
    availability: info ? "local" : "missing",
    sourceRevision: contentVersion ?? (info ? "unversioned" : "missing"),
    contentVersion,
  };
}
