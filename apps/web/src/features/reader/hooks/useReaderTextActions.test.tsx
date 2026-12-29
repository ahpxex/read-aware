/**
 * The reader's note card as the desktop app runs it: `useReaderTextActions`
 * and `useReaderNoteEditor` driving the real `ReaderNoteCard`, the annotation
 * store's note commands and their event commit, with only the native store
 * answered (`commit_events`, `annotation_get`). The harness wires the card
 * the way `FoliateReaderView` does; the page and its engine are not part of it.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import type { LibraryBook } from "@/features/library/lib/library-types";
import { ReaderNoteCard } from "../components/ReaderNoteCard";
import { useReaderTextActions } from "./useReaderTextActions";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

const book = (id: string, title: string): LibraryBook => ({
  id,
  title,
  author: "",
  format: "epub",
  fileName: `${id}.epub`,
  mimeType: "application/epub+zip",
  fileSize: 1,
  coverStatus: "none",
  coverBlobKey: null,
  coverLocal: false,
  coverVersion: null,
  fileLocal: true,
  annotationCount: 0,
  createdAt: "2026-12-20",
  updatedAt: "2026-12-20",
  lastOpenedAt: null,
  progressPercent: 10,
  readingStatus: "reading",
  progress: null,
  progressObservedAt: null,
  progressObservedCounter: null,
  coverUrl: null,
});

const dune = book("book-dune", "Dune");
const passage = {
  text: "Fear is the mind-killer.",
  cfiRange: "epubcfi(/6/4!/4/2/1:0)",
  chapterHref: "chapter1.xhtml",
};

/** No page shows what is written. */
const noMarks = { current: null };

/** The reader's note card for the selected passage, wired as FoliateReaderView wires it. */
function NoteCardHarness({ selectedBook }: { selectedBook: LibraryBook | null }) {
  const selection = selectedBook ? { ...passage, anchorRect: null } : null;
  const { handleAddNote, noteEditor } = useReaderTextActions({
    selectedBook,
    selection,
    selectionRef: { current: selection },
    activeAnnotation: null,
    setActiveAnnotation: () => {},
    textUnitNavigator: { current: null, position: null },
    clearSelection: () => {},
    currentChapterHrefRef: { current: passage.chapterHref },
    marksRef: noMarks,
  });
  return (
    <>
      <button type="button" onClick={handleAddNote}>
        Add note
      </button>
      <ReaderNoteCard
        key={noteEditor.draftKey}
        open={noteEditor.isOpen}
        phone={false}
        anchorRect={noteEditor.anchorRect}
        target={noteEditor.target}
        onOpenChat={() => {}}
        notes={[]}
        editingId={noteEditor.editing?.id ?? null}
        text={noteEditor.text}
        onTextChange={noteEditor.setText}
        onEdit={(note) => void noteEditor.edit(note)}
        onDelete={(note) => void noteEditor.remove(note)}
        onDone={() => void noteEditor.done()}
        isSaving={noteEditor.isSaving}
        doneShortcut={["⌘", "↩"]}
        marks={null}
      />
    </>
  );
}

function committed() {
  const commits = app.native.callsTo("commit_events") as Array<{ events: Array<{ type: string; payload: unknown }> }>;
  return commits.flatMap((commit) => commit.events.map((event) => [event.type, event.payload]));
}

/** The store keeps a note: the commit is accepted (when `accepted` says) and the row reads back. */
function storeAcceptsNotes(accepted: () => unknown = () => ({ appended: 1, applied: 1 })) {
  app.native.answer("commit_events", accepted);
  app.native.answer("annotation_get", ({ id }: { id: string }) => ({
    id,
    bookId: dune.id,
    type: "note",
    text: passage.text,
    content: "",
    cfiRange: passage.cfiRange,
    chapterHref: passage.chapterHref,
    createdAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:00:00.000Z",
    revision: `ann1:${"0".repeat(63)}1`,
  }));
}

async function writeNote(text: string) {
  await app.user.click(app.screen.getByRole("button", { name: "Add note" }));
  await app.user.type(await app.screen.findByRole("textbox", { name: "Your note" }), text);
}

test("a note still being written when the book closes is saved, not dropped", async () => {
  storeAcceptsNotes();
  await app.render(<NoteCardHarness selectedBook={dune} />);
  await writeNote("Litany against fear");

  // The book closes (or another opens) with the card still open: no tap on
  // the page, no Escape, nothing that would have saved it first.
  await app.render(<NoteCardHarness selectedBook={null} />);

  await eventually(() => expect(committed()).toHaveLength(1));
  expect(committed()).toEqual([
    [
      "note.created",
      expect.objectContaining({
        bookId: dune.id,
        anchor: passage.cfiRange,
        chapterHref: passage.chapterHref,
        quotedText: passage.text,
        body: "Litany against fear",
      }),
    ],
  ]);
  expect(app.screen.queryByRole("textbox", { name: "Your note" })).toBeNull();
});

test("a note still being written when the reader itself goes away is saved", async () => {
  storeAcceptsNotes();
  await app.render(<NoteCardHarness selectedBook={dune} />);
  await writeNote("Litany against fear");

  // The reader lets go of the book entirely (its file was removed, say).
  await app.render(<></>);

  await eventually(() => expect(committed()).toHaveLength(1));
  expect(committed()[0]).toEqual(["note.created", expect.objectContaining({ body: "Litany against fear" })]);
});

test("a note the store refuses as the book closes is reported in the app's words", async () => {
  app.native.fail("commit_events", "db/locked", "database is locked");
  await app.render(<NoteCardHarness selectedBook={dune} />);
  await writeNote("Litany against fear");

  await app.render(<NoteCardHarness selectedBook={null} />);

  // There is no card left to keep the text in, so the failure is said, not swallowed.
  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn’t save the note");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
});

test("a note being saved as the book closes is written once", async () => {
  let accept!: () => void;
  storeAcceptsNotes(() => new Promise((resolve) => (accept = () => resolve({ appended: 1, applied: 1 }))));
  await app.render(<NoteCardHarness selectedBook={dune} />);
  await writeNote("Litany against fear");
  // Done saves; the book closes while the store is still writing.
  await app.user.keyboard("{Control>}{Enter}{/Control}");
  await eventually(() => expect(committed()).toHaveLength(1));

  await app.render(<NoteCardHarness selectedBook={null} />);
  accept();

  await eventually(() => expect(app.native.callsTo("annotation_get")).toHaveLength(1));
  expect(committed()).toHaveLength(1);
});
