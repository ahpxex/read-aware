import type { DomainActor } from "@/platform/domain-actor";
/**
 * Storage for annotations (highlights, notes, asks): the desktop SQLite
 * `annotations` table (Rust `annotation_*` commands).
 * Desktop-only — the browser build is a pure UI shell (Storybook feeds
 * components fixture props): reads come back empty so surfaces render their
 * empty states, writes throw instead of pretending to persist.
 */

import { invoke } from "@/platform/ipc";
import { normalizeAnnotationPageQuery, type AnnotationPageQuery, type BookTextRange } from "@read-aware/core";
import type { Annotation, Highlight, Note, Observed } from "./annotation-types";
import { isTauri } from "@/platform/environment";
import { commitDomainEventBatch, type DomainEventDraft } from "@/platform/domain-events";

type CreationSource = { range?: BookTextRange; signal?: AbortSignal; beforeDispatch?: () => Promise<void> };
async function commitCreation(draft: DomainEventDraft, source?: CreationSource): Promise<void> {
  assertDesktop("Creating an annotation");
  // Cancellation after dispatch must not conceal a successful durable write;
  // the shared batch commit resolves and broadcasts once dispatched.
  await commitDomainEventBatch([draft], { signal: source?.signal, beforeDispatch: source?.beforeDispatch });
}

function assertDesktop(what: string): never | void {
  if (!isTauri()) {
    throw new Error(`${what} is desktop-only — the browser build is a UI shell without storage.`);
  }
}

// Generic annotation operations.
//
// Every intent-level function below states its change as an event and lets
// `commitDomainEvents` append + apply it in one transaction, then reads the
// stored row back — the projection is derived, never written here.

export async function getAnnotation(id: string): Promise<Observed | null> {
  if (!isTauri()) return null;
  return (await invoke<Observed | null>("annotation_get", { id })) ?? null;
}

export async function pageAnnotations(
  input?: AnnotationPageQuery,
): Promise<{ items: Annotation[]; nextCursor: string | null; consistency: "live" }> {
  const query = normalizeAnnotationPageQuery(input);
  assertDesktop("Paging annotations");
  return invoke("annotations_page", { input: query });
}

/** The highlights and notes made from `from` until `to`, in any book, in the order they were made. */
export async function annotationsMade(from: Date, to: Date): Promise<Annotation[]> {
  if (!isTauri()) return [];
  return invoke<Annotation[]>("annotations_made", { from: from.toISOString(), to: to.toISOString() });
}

/** When the earliest and the latest highlight or note were made. */
export type AnnotationsMadeSpan = { first: string; last: string };

/** The span the highlights and notes of all books were made in; null before there is one. */
export async function annotationsMadeSpan(): Promise<AnnotationsMadeSpan | null> {
  if (!isTauri()) return null;
  return invoke<AnnotationsMadeSpan | null>("annotations_made_span");
}

/** Read back a row the store just derived from an event. */
async function requireStored(id: string): Promise<Observed> {
  const stored = await getAnnotation(id);
  if (!stored) throw new Error(`Annotation ${id} was not persisted`);
  return stored;
}

/** A book's annotations, or every one, newest first; each can be changed from what was read. */
export async function listAnnotations(filters?: { bookId?: string }): Promise<Observed[]> {
  if (!isTauri()) return [];
  const all = await invoke<Observed[]>("annotations_list", { bookId: filters?.bookId ?? null });
  return all.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

// Highlight operations
export async function createHighlight(
  bookId: string,
  cfiRange: string | null,
  chapterHref: string | null,
  text: string,
  color: Highlight["color"] = "yellow",
  style: NonNullable<Highlight["style"]> = "highlight",
  origin?: DomainActor,
  source?: CreationSource,
): Promise<Observed<Highlight>> {
  const highlightId = crypto.randomUUID();
  await commitCreation(
    {
      type: "highlight.created",
      payload: {
        highlightId,
        bookId,
        range: source?.range,
        anchor: cfiRange ?? undefined,
        chapterHref: chapterHref ?? undefined,
        text,
        color,
        style,
      },
      origin,
    },
    source,
  );
  return requireStored(highlightId) as Promise<Observed<Highlight>>;
}

/** One annotation brought in from another reading app (docs/features/annotation-import.md). */
export type ImportedAnnotationRecord =
  | {
      kind: "highlight";
      bookId: string;
      /** Absent when the passage could not be placed in the book's text. */
      range?: BookTextRange;
      text: string;
      color: Highlight["color"];
      style: NonNullable<Highlight["style"]>;
      createdAt?: string;
    }
  | {
      kind: "note";
      bookId: string;
      range?: BookTextRange;
      quotedText?: string;
      body: string;
      createdAt?: string;
    };

/**
 * Record imported annotations as one atomic batch, created like the
 * reader's own: a ranged one keeps its range and anchor, and the caller
 * proves before dispatch that the book's source is the one it read
 * (`captureAnnotationSource`).
 */
export async function commitImportedAnnotations(
  records: readonly ImportedAnnotationRecord[],
  origin: DomainActor,
  source: { signal?: AbortSignal; beforeDispatch?: () => Promise<void> },
): Promise<void> {
  assertDesktop("Importing annotations");
  if (!records.length) return;
  const drafts: DomainEventDraft[] = records.map((record) => {
    const placed = record.range ? { range: record.range, anchor: record.range.cfi } : {};
    const when = record.createdAt ? { createdAt: record.createdAt } : {};
    return record.kind === "highlight"
      ? {
          type: "highlight.created",
          payload: {
            highlightId: crypto.randomUUID(),
            bookId: record.bookId,
            ...placed,
            text: record.text,
            color: record.color,
            style: record.style,
            ...when,
          },
          origin,
        }
      : {
          type: "note.created",
          payload: {
            noteId: crypto.randomUUID(),
            bookId: record.bookId,
            ...placed,
            ...(record.quotedText ? { quotedText: record.quotedText } : {}),
            body: record.body,
            ...when,
          },
          origin,
        };
  });
  await commitDomainEventBatch(drafts, source);
}

// Note operations
export async function createNote(
  bookId: string,
  cfiRange: string | null,
  chapterHref: string | null,
  text: string,
  content: string,
  origin?: DomainActor,
  source?: CreationSource,
): Promise<Observed<Note>> {
  const noteId = crypto.randomUUID();
  await commitCreation(
    {
      type: "note.created",
      payload: {
        noteId,
        bookId,
        range: source?.range,
        anchor: cfiRange ?? undefined,
        chapterHref: chapterHref ?? undefined,
        quotedText: text || undefined,
        body: content,
      },
      origin,
    },
    source,
  );
  return requireStored(noteId) as Promise<Observed<Note>>;
}
