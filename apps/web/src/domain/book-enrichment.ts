import { causalActor, type DomainActor } from "../platform/domain-actor";
import { AppError, type BookEnrichmentSnapshot, type BookEnrichmentReceipt } from "@read-aware/core";
import { getBookRecord, hasLocalBookFile } from "../features/library/lib/library-db";
import { enrichmentQueue, ENRICHMENT_FORMATS, metadataNeedsEnrichment } from "../features/library/lib/book-enrichment";
import { isTauri } from "../platform/environment";

function validate(id: string) {
  if (typeof id !== "string" || !id.trim() || id.length > 256)
    throw new AppError("ui/invalid-target", "Invalid book ID");
  if (!isTauri()) throw new AppError("ui/unavailable", "Enrichment requires the desktop app");
}

export async function getBookEnrichment(bookId: string, signal?: AbortSignal): Promise<BookEnrichmentSnapshot> {
  validate(bookId);
  signal?.throwIfAborted();
  const book = await getBookRecord(bookId);
  if (!book) throw new AppError("reader/book-not-found", "Book not found");
  const sourceLocal = await hasLocalBookFile(bookId);
  signal?.throwIfAborted();
  return {
    bookId,
    cover: { status: book.coverStatus, local: book.coverStatus === "ready" && book.coverLocal },
    metadataPending: metadataNeedsEnrichment(book),
    supported: ENRICHMENT_FORMATS.has(book.format),
    sourceLocal,
    job: enrichmentQueue.snapshot(bookId),
  };
}

export async function retryBookEnrichment(
  bookId: string,
  origin: DomainActor,
  signal?: AbortSignal,
): Promise<BookEnrichmentReceipt> {
  origin = causalActor(origin);
  const snapshot = await getBookEnrichment(bookId, signal);
  signal?.throwIfAborted();
  if (["queued", "running"].includes(snapshot.job.phase)) return { status: "already-running", snapshot };
  if (!snapshot.supported || !snapshot.sourceLocal) return { status: "unavailable", snapshot };
  const cover = snapshot.cover.status === "unchecked",
    metadata = snapshot.metadataPending;
  if (!cover && !metadata) return { status: "not-needed", snapshot };
  const entry = enrichmentQueue.enqueue({ bookId, cover, metadata, origin });
  return { status: "queued", snapshot: { ...snapshot, job: { ...entry.job } } };
}
