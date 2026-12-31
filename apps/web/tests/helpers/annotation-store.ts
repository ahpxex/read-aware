import type { Highlight, Note, Observed } from "@/features/annotations";
import type { NativeShell } from "./native-shell";

export type StoredRow = Observed<Highlight> | Observed<Note>;
type Payload = Record<string, unknown>;
type Event = { type: string; payload: string | Payload; createdAt?: string };

const NOW = "2026-12-21T10:00:00.000Z";
const token = (write: number) => `ann1:${String(write).padStart(64, "0")}`;

/**
 * The store's side of marks and notes: it keeps what is committed, gives every
 * read the token of the row's last write, and takes a change only from a row
 * still as it was read (`annotations_commit_inner` in crates/store).
 */
export function storeKeepsAnnotations(native: NativeShell, stored: readonly StoredRow[] = []) {
  let rows: StoredRow[] = [...stored];
  let writes = stored.length;
  const committed: Array<{ type: string; payload: Payload }> = [];
  const find = (id: string) => rows.find((row) => row.id === id) ?? null;

  const apply = ({ type, payload: sent, createdAt }: Event) => {
    const payload = typeof sent === "string" ? (JSON.parse(sent) as Payload) : sent;
    committed.push({ type, payload });
    const id = String(payload.highlightId ?? payload.noteId);
    const revision = token(++writes);
    const change = (patch: Payload) => {
      rows = rows.map((row) => (row.id === id ? ({ ...row, ...patch, revision } as StoredRow) : row));
    };
    if (type === "highlight.created" || type === "note.created") {
      const base = {
        id,
        bookId: String(payload.bookId),
        cfiRange: (payload.anchor as string | undefined) ?? null,
        chapterHref: (payload.chapterHref as string | undefined) ?? null,
        // An import, or an undone delete, says when it was made.
        createdAt: (payload.createdAt as string | undefined) ?? NOW,
        updatedAt: (payload.createdAt as string | undefined) ?? NOW,
        revision,
      };
      const row =
        type === "highlight.created"
          ? { ...base, type: "highlight", text: payload.text, color: payload.color, style: payload.style }
          : { ...base, type: "note", text: payload.quotedText ?? "", content: payload.body };
      rows = [...rows, row as StoredRow];
    } else if (type === "highlight.recolored")
      change({ color: payload.color, ...(payload.style ? { style: payload.style } : {}), updatedAt: createdAt ?? NOW });
    else if (type === "note.updated") change({ content: payload.body, updatedAt: createdAt ?? NOW });
    else if (type.endsWith(".removed")) rows = rows.filter((row) => row.id !== id);
  };

  native
    .answer("annotations_list", ({ bookId }: { bookId: string | null }) =>
      rows.filter((row) => bookId === null || row.bookId === bookId),
    )
    .answer("annotation_get", ({ id }: { id: string }) => find(id))
    .answer("commit_events", ({ events }: { events: Event[] }) => {
      events.forEach(apply);
      return { appended: events.length, applied: events.length };
    })
    .answer(
      "annotations_commit",
      (sent: { events: Event[]; conditions: Array<{ annotationId: string; expectedRevision: string }> }) => {
        for (const { annotationId, expectedRevision } of sent.conditions) {
          const row = find(annotationId);
          if (!row) throw { code: "annotations/not-found", message: "Annotation no longer exists" };
          if (row.revision !== expectedRevision)
            throw { code: "annotations/conflict", message: "Annotation changed since it was read" };
        }
        sent.events.forEach(apply);
        return {
          atomic: true,
          changes: sent.conditions.map(({ annotationId }) => ({
            annotationId,
            revision: find(annotationId)?.revision ?? null,
          })),
        };
      },
    );
  return { committed, rows: () => rows };
}
