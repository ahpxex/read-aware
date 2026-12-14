import type { DomainActor } from "../../../platform/domain-actor";
/**
 * Storage for annotations (highlights, notes, asks): the desktop SQLite
 * `annotations` table (Rust `annotation_*` commands; search is FTS5-backed).
 * Desktop-only — the browser build is a pure UI shell (Storybook feeds
 * components fixture props): reads come back empty so surfaces render their
 * empty states, writes throw instead of pretending to persist.
 */

import { invoke } from "../../../platform/ipc";
import { normalizeAnnotationPageQuery, type AnnotationPageQuery, type BookTextRange } from "@read-aware/core";
import type { Annotation, AnnotationFilters, Ask, Highlight, Note } from "./annotation-types";
import { isTauri } from "../../../platform/environment";
import { commitDomainEventBatch, commitDomainEvents, type DomainEventDraft } from "../../../platform/domain-events";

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

/** Filter + newest-first sort applied to the SQLite result set. */
function filterAndSortAnnotations(annotations: Annotation[], filters?: AnnotationFilters): Annotation[] {
  let result = annotations;
  if (filters?.bookId) result = result.filter((a) => a.bookId === filters.bookId);
  if (filters?.type) result = result.filter((a) => a.type === filters.type);
  if (filters?.searchQuery) {
    const query = filters.searchQuery.toLowerCase();
    result = result.filter(
      (a) => a.text.toLowerCase().includes(query) || ("content" in a && a.content?.toLowerCase().includes(query)),
    );
  }
  return [...result].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

// Generic annotation operations.
//
// Every intent-level function below states its change as an event and lets
// `commitDomainEvents` append + apply it in one transaction, then reads the
// stored row back — the projection is derived, never written here.

export async function getAnnotation(id: string): Promise<Annotation | null> {
  if (!isTauri()) return null;
  return (await invoke<Annotation | null>("annotation_get", { id })) ?? null;
}

export async function pageAnnotations(
  input?: AnnotationPageQuery,
): Promise<{ items: Annotation[]; nextCursor: string | null; consistency: "live" }> {
  const query = normalizeAnnotationPageQuery(input);
  assertDesktop("Paging annotations");
  return invoke("annotations_page", { input: query });
}

/** One book's note/highlight tallies, from the native aggregate. */
export type BookAnnotationCountRow = { bookId: string; notes: number; highlights: number };

/**
 * Library-wide note/highlight tallies per book (`annotation_counts`, a SQLite
 * `GROUP BY`). Asks and legacy kinds are not counted; books with neither notes
 * nor highlights have no row.
 */
export async function countAnnotationsByBook(): Promise<BookAnnotationCountRow[]> {
  if (!isTauri()) return [];
  return invoke<BookAnnotationCountRow[]>("annotation_counts");
}

/** Read back a row the store just derived from an event. */
async function requireStored(id: string): Promise<Annotation> {
  const stored = await getAnnotation(id);
  if (!stored) throw new Error(`Annotation ${id} was not persisted`);
  return stored;
}

export async function listAnnotations(filters?: AnnotationFilters): Promise<Annotation[]> {
  if (!isTauri()) return [];
  const query = filters?.searchQuery?.trim();
  if (query) {
    // FTS5-backed (annotations_fts, CJK bigram segmentation — see storage.rs
    // migration v4): word/bigram matching with English prefix support, instead
    // of loading every annotation and substring-scanning.
    const matched = await invoke<Annotation[]>("annotations_search", {
      query,
      bookId: filters?.bookId ?? null,
      kind: filters?.type ?? null,
    });
    // Rust returns relevance (BM25) order; the annotation lists render
    // newest-first, so re-sort here (searchQuery already applied).
    return filterAndSortAnnotations(matched, {
      bookId: filters?.bookId,
      type: filters?.type,
    });
  }
  const all = await invoke<Annotation[]>("annotations_list", { bookId: filters?.bookId ?? null });
  return filterAndSortAnnotations(all, filters);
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
): Promise<Highlight> {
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
  return requireStored(highlightId) as Promise<Highlight>;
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

export async function listHighlights(bookId?: string): Promise<Highlight[]> {
  const annotations = await listAnnotations({ bookId, type: "highlight" });
  return annotations as Highlight[];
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
): Promise<Note> {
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
  return requireStored(noteId) as Promise<Note>;
}

export async function listNotes(bookId?: string): Promise<Note[]> {
  const annotations = await listAnnotations({ bookId, type: "note" });
  return annotations as Note[];
}

// Ask operations (passive traces of the book thread; written by the agent runtime)
export async function createAsk(
  bookId: string,
  cfiRange: string | null,
  chapterHref: string | null,
  text: string,
): Promise<Ask> {
  const askId = crypto.randomUUID();
  await commitDomainEvents({
    type: "ask.recorded",
    payload: {
      askId,
      bookId,
      anchor: cfiRange ?? undefined,
      chapterHref: chapterHref ?? undefined,
      text,
    },
    // Asks are the agent runtime's passive traces — never a direct user write.
    origin: "agent",
  });
  return requireStored(askId) as Promise<Ask>;
}
