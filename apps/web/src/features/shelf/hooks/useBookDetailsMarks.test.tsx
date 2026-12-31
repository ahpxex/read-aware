/**
 * A book's marks in its details: the book's contents are read once, only
 * while the details are open and there is something to group; what goes wrong
 * is said without taking the marks away. Only the native store answers.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import type { QuestionNotes } from "@/features/ai";
import type { Highlight } from "@/features/annotations";
import { useBookDetailsMarks, type BookDetailsMarks, type ObservedAnnotations } from "./useBookDetailsMarks";

let app: AppDom;
let details: BookDetailsMarks;
beforeEach(async () => {
  app = await installAppDom();
  // The book is gone from the store: its contents can't be read.
  app.native.answer("library_get_book", null);
});
afterEach(() => app.cleanup());

const highlight: Highlight = {
  id: "h1",
  bookId: "walden",
  type: "highlight",
  color: "yellow",
  cfiRange: "epubcfi(/6/2!/4/2,/1:0,/1:10)",
  chapterHref: "chapter-1.xhtml",
  text: "Simplify, simplify.",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};
const observed = (patch: Partial<ObservedAnnotations> = {}): ObservedAnnotations => ({
  annotations: [highlight],
  isLoading: false,
  loadFailed: false,
  refresh: () => {},
  remove: async () => null,
  ...patch,
});
const questions: QuestionNotes = {
  threads: [],
  marks: [],
  isLoading: false,
  loadFailure: null,
  retryLoad: () => {},
  remove: () => {},
  unmark: () => {},
  open: () => {},
};
type Props = { open?: boolean; annotations?: ObservedAnnotations; onClose?: () => void };
const some = observed();
function Details({ open = true, annotations = some, onClose = () => {} }: Props) {
  details = useBookDetailsMarks("walden", open, onClose, annotations, questions);
  return null;
}
const contentsReads = () => app.native.callsTo("library_get_book").length;

test("the contents are read only for open details with something to group", async () => {
  await app.render(<Details open={false} />);
  await act(async () => {});
  expect(contentsReads()).toBe(0);
  const none = observed({ annotations: [] });
  await app.render(<Details annotations={none} />);
  await act(async () => {});
  expect(contentsReads()).toBe(0);
  await app.render(<Details />);
  await eventually(() => expect(contentsReads()).toBeGreaterThan(0));
  // Contents that can't be read cost the headings, not the marks.
  expect(details.marks).toEqual([highlight]);
  expect(details.chapters).toEqual([]);
  expect(app.screen.queryByRole("status")).toBeNull();
});

test("a mark that can't be deleted says why, in the app's words", async () => {
  const refused = observed({ remove: () => Promise.reject(new Error("SQLITE_BUSY")) });
  await app.render(<Details annotations={refused} />);
  await act(async () => details.remove("h1"));
  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn’t delete the annotation");
  expect(toast.textContent).not.toContain("SQLITE_BUSY");
});
