/**
 * Bringing one book's annotations from another reading app into the library
 * (docs/features/annotation-import.md). Each passage is looked up in the
 * book's own text and placed where it is certain (`placeAnnotations`);
 * every annotation is kept, placed or not, except one the library already
 * holds — so importing the same file again adds nothing.
 */
import { errorCode, type HighlightColor, type HighlightStyle } from "@read-aware/core";
import type { DomainActor } from "../../../../platform/domain-actor";
import type { BookQuoteLocations, BookQuoteResult } from "../../../library";
import type { Annotation } from "../annotation-types";
import type { ImportedAnnotationRecord } from "../annotation-db";
import { placeAnnotations } from "./annotation-placement";
import { compactText, type ImportedAnnotation, type ImportedBook } from "./imported-annotations";

/** The longest passage a ranged annotation carries (crates/store `annotation_range`). */
const MAX_QUOTE_CHARS = 48_000;
/** The longest note body the annotation commands accept. */
const MAX_BODY_CHARS = 100_000;
/** Annotations committed per atomic batch: a large import reports progress and fails in parts. */
const BATCH = 250;

export type ImportDeps = {
  locate(bookId: string, quotes: readonly string[], signal?: AbortSignal): Promise<BookQuoteLocations>;
  existing(bookId: string): Promise<Annotation[]>;
  captureSource(bookId: string, signal?: AbortSignal): Promise<() => Promise<void>>;
  commit(
    records: readonly ImportedAnnotationRecord[],
    origin: DomainActor,
    source: { signal?: AbortSignal; beforeDispatch?: () => Promise<void> },
  ): Promise<void>;
  /** Whether a failed read means the book has no text here (no file on this device, …), as opposed to a failure. */
  isTextUnavailable(error: unknown): boolean;
  warn(message: string, error: unknown): void;
};

export type BookImportOutcome = {
  bookId: string;
  /** Imported and placed in the book's text. */
  placed: number;
  /** Imported without a place: the passage was not found, or found more than once. */
  unplaced: number;
  /** Already in the library. */
  duplicates: number;
  /** Why no passage of this book could be looked up (its file is not on this device, …). */
  textUnavailable?: string;
  /** Why the import of this book stopped; what was counted before it is kept. */
  failed?: string;
};

const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);

/** The same annotation, whichever import or device wrote it: kind, place, text and note. */
function identity(kind: string, anchor: string | null | undefined, text: string | undefined, body?: string | null) {
  return [kind, anchor ?? "", compactText(text ?? ""), (body ?? "").trim()].join("\u0000");
}

function existingIdentity(annotation: Annotation): string | null {
  if (annotation.type === "highlight") return identity("highlight", annotation.cfiRange, annotation.text);
  if (annotation.type === "note") return identity("note", annotation.cfiRange, annotation.text, annotation.content);
  return null;
}

function record(
  bookId: string,
  annotation: ImportedAnnotation,
  placed: { range: ImportedAnnotationRecord["range"]; text: string } | null,
): ImportedAnnotationRecord {
  const when = annotation.createdAt ? { createdAt: annotation.createdAt } : {};
  const passage = placed?.text ?? (annotation.quote ? clip(annotation.quote, MAX_QUOTE_CHARS) : undefined);
  if (annotation.kind === "highlight")
    return {
      kind: "highlight",
      bookId,
      ...(placed ? { range: placed.range } : {}),
      text: passage ?? "",
      color: annotation.color ?? ("yellow" satisfies HighlightColor),
      style: annotation.style ?? ("highlight" satisfies HighlightStyle),
      ...when,
    };
  return {
    kind: "note",
    bookId,
    ...(placed ? { range: placed.range } : {}),
    ...(passage ? { quotedText: passage } : {}),
    body: clip(annotation.body ?? "", MAX_BODY_CHARS),
    ...when,
  };
}

export async function importBookAnnotations(
  bookId: string,
  book: ImportedBook,
  deps: ImportDeps,
  origin: DomainActor,
  signal?: AbortSignal,
  onCommitted?: (count: number) => void,
): Promise<BookImportOutcome> {
  const outcome: BookImportOutcome = { bookId, placed: 0, unplaced: 0, duplicates: 0 };
  const annotations = book.annotations.filter(
    (annotation) => annotation.quote?.trim() || (annotation.kind === "note" && annotation.body?.trim()),
  );
  if (!annotations.length) return outcome;

  const quotes = [...new Set(annotations.flatMap((annotation) => (annotation.quote ? [annotation.quote] : [])))];
  let beforeDispatch: (() => Promise<void>) | undefined;
  const located = new Map<ImportedAnnotation, BookQuoteResult>();
  let sectionIds: readonly string[] = [];
  if (quotes.length)
    try {
      // Captured before the text is read, so a change in between is caught at dispatch.
      beforeDispatch = await deps.captureSource(bookId, signal);
      const found = await deps.locate(bookId, quotes, signal);
      sectionIds = found.sectionIds;
      // An unread section may hold another occurrence: no passage is proven unique.
      const results = found.skippedSections
        ? found.results.map((result) => ({ ...result, incomplete: true }))
        : found.results;
      const byQuote = new Map(quotes.map((quote, index) => [quote, results[index]]));
      for (const annotation of annotations)
        if (annotation.quote) located.set(annotation, byQuote.get(annotation.quote)!);
    } catch (error) {
      signal?.throwIfAborted();
      // Any other failed read fails this book's import, rather than leaving it unplaced.
      if (!deps.isTextUnavailable(error)) throw error;
      // The annotations are still the user's: they are kept, unplaced.
      deps.warn("Annotation import could not read the book's text", error);
      outcome.textUnavailable = errorCode(error) ?? "internal";
      beforeDispatch = undefined;
    }
  const placements = placeAnnotations(annotations, located, sectionIds);

  const known = new Set((await deps.existing(bookId)).map(existingIdentity).filter((key) => key !== null));
  // An annotation imported unplaced before (the book's file was not here, …)
  // is the same one when its passage can be placed now.
  const unplacedBefore = (kind: string, quote: string | undefined, body?: string) =>
    known.has(identity(kind, "", quote, body));
  const records: ImportedAnnotationRecord[] = [];
  for (const [index, annotation] of annotations.entries()) {
    const placement = placements[index];
    const match = placement.status === "placed" ? placement.match : null;
    const next = record(bookId, annotation, match ? { range: match.range, text: match.text } : null);
    const key =
      next.kind === "highlight"
        ? identity("highlight", next.range?.cfi, next.text)
        : identity("note", next.range?.cfi, next.quotedText, next.body);
    const quote = annotation.quote ? clip(annotation.quote, MAX_QUOTE_CHARS) : undefined;
    if (
      known.has(key) ||
      (next.range &&
        (unplacedBefore(next.kind, quote, next.kind === "note" ? next.body : undefined) ||
          unplacedBefore(next.kind, match?.text, next.kind === "note" ? next.body : undefined)))
    ) {
      outcome.duplicates++;
      continue;
    }
    known.add(key);
    records.push(next);
  }

  for (let start = 0; start < records.length; start += BATCH) {
    const batch = records.slice(start, start + BATCH);
    try {
      // Only ranged annotations depend on the text read being current.
      await deps.commit(batch, origin, {
        signal,
        ...(batch.some((entry) => entry.range) && beforeDispatch ? { beforeDispatch } : {}),
      });
    } catch (error) {
      signal?.throwIfAborted();
      deps.warn("Annotation import failed to record a batch", error);
      outcome.failed = errorCode(error) ?? "internal";
      return outcome;
    }
    const placedInBatch = batch.filter((entry) => entry.range).length;
    outcome.placed += placedInBatch;
    outcome.unplaced += batch.length - placedInBatch;
    onCommitted?.(batch.length);
  }
  return outcome;
}
