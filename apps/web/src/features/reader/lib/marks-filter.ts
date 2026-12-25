import type { NotesListMark } from "@/features/annotations";
import { matchNotesListMarks } from "./contents-search";

/** "note" takes the questions asked about a book too: each is a note on it. */
export type MarksFilter = "all" | "highlight" | "note";

/** The marks a kind and a search leave, in the order given; a blank search leaves them all. */
export function filterMarks<TMark extends NotesListMark>(
  marks: readonly TMark[],
  filter: MarksFilter,
  query: string,
): TMark[] {
  const ofKind = marks.filter((mark) => filter === "all" || (mark.type === "highlight") === (filter === "highlight"));
  const trimmed = query.trim();
  return trimmed ? matchNotesListMarks(ofKind, trimmed) : ofKind;
}
