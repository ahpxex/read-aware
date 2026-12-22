/**
 * The store's side of marking a passage: it keeps what the reader commits and
 * reads it back, so the page draws the marks as it does over the desktop
 * store. Which marks exist is the test's to say; how they are drawn, hit and
 * changed is the reader's.
 */
import type { Annotation } from "@/features/annotations/lib/annotation-types";
import type { NativeShell } from "@tests/helpers/native-shell";
import { MARKED_SENTENCE, NOVEL_CHAPTERS } from "./books";

type Row = Annotation & { revision: string };
type Committed = { type: string; payload: Record<string, unknown> };

/** Where `MARKED_SENTENCE` is in the novel. */
export const MARKED_CFI = "epubcfi(/6/2!/4/4[opening],/1:0,/1:16)";

const revision = (count: number) => `ann1:${String(count).padStart(64, "0")}`;

/** A mark on the novel's marked sentence; `bookId` is filled in by the store. */
export const mark = (patch: Partial<Row> & Pick<Row, "id" | "type">): Row =>
  ({
    bookId: "",
    text: MARKED_SENTENCE,
    cfiRange: MARKED_CFI,
    chapterHref: NOVEL_CHAPTERS.one.href,
    createdAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T10:00:00.000Z",
    revision: revision(1),
    ...(patch.type === "highlight" ? { color: "yellow", style: "highlight" } : { content: "A note" }),
    ...patch,
  }) as Row;

export function storeKeepsMarks(native: NativeShell, stored: Row[] = []) {
  let rows = stored;
  const committed: Committed[] = [];
  const now = "2026-12-21T10:00:00.000Z";
  const apply = ({ type, payload }: Committed) => {
    committed.push({ type, payload });
    const id = String(payload.highlightId ?? payload.noteId);
    const place = {
      bookId: String(payload.bookId),
      cfiRange: (payload.anchor as string | undefined) ?? null,
      chapterHref: (payload.chapterHref as string | undefined) ?? null,
      createdAt: now,
      updatedAt: now,
    };
    if (type === "highlight.created")
      rows = [
        ...rows,
        mark({
          ...place,
          id,
          type: "highlight",
          text: String(payload.text),
          color: payload.color,
          style: payload.style,
        } as Row),
      ];
    else if (type === "note.created")
      rows = [
        ...rows,
        mark({ ...place, id, type: "note", text: String(payload.quotedText), content: String(payload.body) } as Row),
      ];
    else if (type.endsWith(".removed")) rows = rows.filter((row) => row.id !== id);
    else if (type === "highlight.recolored")
      rows = rows.map((row) =>
        row.id === id ? ({ ...row, color: payload.color, revision: revision(committed.length + 1) } as Row) : row,
      );
  };
  const applyAll = (events: Array<{ type: string; payload: string | Record<string, unknown> }>) => {
    for (const { type, payload } of events)
      apply({ type, payload: typeof payload === "string" ? JSON.parse(payload) : payload });
  };
  native
    .answer("annotations_list", ({ bookId }: { bookId: string | null }) =>
      rows.map((row) => ({ ...row, bookId: bookId ?? row.bookId })),
    )
    .answer("annotation_get", ({ id }: { id: string }) => {
      const row = rows.find((item) => item.id === id);
      if (!row) return null;
      const { revision: _, ...annotation } = row;
      return annotation;
    })
    .answer("commit_events", ({ events }: { events: Committed[] }) => {
      applyAll(events);
      return { appended: events.length, applied: events.length };
    })
    .answer("annotations_commit", ({ events }: { events: Committed[] }) => {
      applyAll(events);
      return { atomic: true, changes: [] };
    });
  return { committed };
}
