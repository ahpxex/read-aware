/**
 * What the reader does to a passage, on each surface that offers it: the live
 * selection, the mark they tapped and the unit they read by. The actions run
 * as `FoliateReaderView` runs them, over the annotation store's commands with
 * only the native store answered.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { askAiRequestAtom } from "@/features/ai/state/chat-intent";
import { storeKeepsAnnotations, type StoredRow } from "@tests/helpers/annotation-store";
import type { Highlight, Observed } from "@/features/annotations";
import { DEFAULT_COLOR_KEY, getDefaultMarkColor } from "@/features/annotations/lib/annotation-prefs";
import { registerSelectionActionContribution } from "@/features/plugins/state/contributions";
import type { LibraryBook } from "@/features/library";
import { createReaderAnnotationMarks } from "../lib/observe-reader-annotations";
import { useReaderTextActions } from "./useReaderTextActions";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  await seedLocalKV({ [DEFAULT_COLOR_KEY]: "green" });
  app.native.answer("set_kv", null);
  getDefaultStore().set(askAiRequestAtom, null);
});
afterEach(async () => {
  getDefaultStore().set(askAiRequestAtom, null);
  await seedLocalKV({ [DEFAULT_COLOR_KEY]: null });
  await app.cleanup();
});

const dune: LibraryBook = { ...libraryBookRow("dune", { title: "Dune", author: "Frank Herbert" }), coverUrl: null };
const at = "2026-12-20T10:00:00.000Z";
const stored = (id: string, patch: Partial<Highlight> = {}): Observed<Highlight> => ({
  id,
  bookId: "dune",
  type: "highlight",
  text: "Fear is the mind-killer.",
  cfiRange: "epubcfi(/6/4!/4/2)",
  chapterHref: "one.xhtml",
  color: "yellow",
  style: "highlight",
  createdAt: at,
  updatedAt: at,
  revision: `ann1:${"0".repeat(63)}1`,
  ...patch,
});
const selection = {
  text: "Fear is the mind-killer.",
  cfiRange: "epubcfi(/6/4!/4/2)",
  chapterHref: "one.xhtml",
  context: "I must not fear. Fear is the mind-killer.",
  anchorRect: { left: 10, top: 20, width: 30, height: 40 },
};
const unit = { text: "I must not fear.", cfiRange: "epubcfi(/6/4!/4/1)" };

type Options = Parameters<typeof useReaderTextActions>[0];
type Actions = ReturnType<typeof useReaderTextActions>;

/** The marks an open book shows, `shown` read from the store; no page draws them here. */
function openBook(shown: StoredRow[] = []) {
  const quiet = async () => undefined;
  const marks = createReaderAnnotationMarks(
    "dune",
    { addAnnotation: quiet, deleteAnnotation: quiet },
    { current: [] },
    { current: [] },
    () => {},
  );
  void marks.show(shown);
  return {
    dispose: () => marks.lifetime.abort(),
    created: (row: Parameters<typeof marks.created>[0]) => void marks.created(row),
    changed: (row: Parameters<typeof marks.changed>[0]) => void marks.changed(row),
    removed: (id: string) => void marks.removed(id),
    highlight: marks.highlight,
    highlightOn: marks.highlightOn,
  };
}

/** The actions of a reader with nothing chosen but what `options` gives, in a book that shows `shown`. */
async function reader(options: Partial<Options> = {}, shown: StoredRow[] = []) {
  const told: unknown[] = [];
  const marks = openBook(shown);
  const marksRef = { current: marks };
  let actions!: Actions;
  function Reader() {
    actions = useReaderTextActions({
      selectedBook: dune,
      selection: null,
      selectionRef: { current: options.selection ?? null },
      activeAnnotation: null,
      setActiveAnnotation: (change) =>
        told.push(["active", typeof change === "function" ? change(options.activeAnnotation ?? null) : change]),
      textUnitNavigator: { current: null, position: null },
      clearSelection: () => told.push("cleared"),
      currentChapterHrefRef: { current: "one.xhtml" },
      marksRef,
      ...options,
    });
    return <p>{actions.noteEditor.isOpen ? `Noting: ${actions.noteEditor.target?.text}` : "No note open"}</p>;
  }
  await app.render(<Reader />);
  return {
    told,
    marks,
    run: (action: (actions: Actions) => unknown) =>
      act(async () => {
        await action(actions);
      }),
  };
}
/** The mark a row holds, for comparing. */
const looks = ({ id, style, color }: Highlight) => ({ id, style, color });
const asked = () => getDefaultStore().get(askAiRequestAtom);
const noteOpen = () => app.screen.queryByText(/^Noting:/)?.textContent ?? null;

test("a selection is marked in the reader's last color, shown at once, and let go", async () => {
  const store = storeKeepsAnnotations(app.native);
  const { told, marks, run } = await reader({ selection });
  await run((actions) => actions.handleHighlight());
  expect(store.committed).toEqual([
    {
      type: "highlight.created",
      payload: expect.objectContaining({
        bookId: "dune",
        anchor: selection.cfiRange,
        chapterHref: "one.xhtml",
        text: selection.text,
        color: "green",
        style: "highlight",
      }),
    },
  ]);
  expect(marks.highlightOn(selection.cfiRange)).toEqual(store.rows()[0] as Observed<Highlight>);
  expect(told).toEqual(["cleared"]);
});

test("a passage selected while the mark before it is still being saved stays selected", async () => {
  storeKeepsAnnotations(app.native);
  const selectionRef: Options["selectionRef"] = { current: selection };
  const { told, run } = await reader({ selection, selectionRef });
  await run((actions) => {
    const saving = actions.handleHighlight();
    selectionRef.current = { ...selection, text: "I must not fear.", cfiRange: "epubcfi(/6/4!/4/1)" };
    return saving;
  });
  expect(told).toEqual([]);
});

test("the menu of a mark opened while the one before is still being changed stays open", async () => {
  storeKeepsAnnotations(app.native, [stored("h1")]);
  const other = { highlight: stored("h2"), anchorRect: selection.anchorRect };
  let open: Options["activeAnnotation"] = { highlight: stored("h1"), anchorRect: selection.anchorRect };
  const { run } = await reader(
    {
      activeAnnotation: open,
      setActiveAnnotation: (change) => {
        open = typeof change === "function" ? change(open) : change;
      },
    },
    [stored("h1")],
  );
  for (const change of [
    (actions: Actions) => actions.handleRecolorAnnotation("pink"),
    (actions: Actions) => actions.handleRemoveAnnotation(),
  ]) {
    await run((actions) => {
      const changing = change(actions);
      open = other;
      return changing;
    });
    expect(open).toBe(other);
  }
});

test("words already marked keep their one mark, restyled", async () => {
  const store = storeKeepsAnnotations(app.native);
  const { told, run } = await reader({ selection });
  // A double press, then the other style: the selection is still there until the store answers.
  await run((actions) => Promise.all([actions.handleHighlight(), actions.handleHighlight()]));
  await run((actions) => actions.handleUnderline());
  expect(store.rows()).toHaveLength(1);
  expect(store.rows()[0]).toMatchObject({ style: "underline", color: "green" });
  expect(store.committed.map(({ type }) => type)).toEqual(["highlight.created", "highlight.recolored"]);
  expect(told).toEqual(["cleared", "cleared", "cleared"]);
});

test("the note card's row marks, restyles, recolors and clears a passage, each press from the one before", async () => {
  const store = storeKeepsAnnotations(app.native);
  const { marks, run } = await reader();
  const passage = { text: selection.text, cfiRange: selection.cfiRange, chapterHref: "one.xhtml" };
  // One after another, as fast as the presses come: none waits for the store.
  await run((actions) =>
    Promise.all([
      actions.markPassage(passage, { style: "underline" }),
      actions.markPassage(passage, { color: "blue" }),
      actions.markPassage(passage, { style: "highlight" }),
      actions.markPassage(passage, { color: "pink" }),
    ]),
  );
  expect(app.screen.queryByRole("status") === null).toBe(true);
  expect(store.rows()).toHaveLength(1);
  expect(store.rows()[0]).toMatchObject({ style: "highlight", color: "pink" });
  expect(marks.highlightOn(passage.cfiRange)).toEqual(store.rows()[0] as Observed<Highlight>);
  expect(getDefaultMarkColor()).toBe("pink");
  // What is chosen already writes nothing.
  const writes = store.committed.length;
  await run((actions) => actions.markPassage(passage, { style: "highlight" }));
  await run((actions) => actions.markPassage(passage, { color: "pink" }));
  expect(store.committed).toHaveLength(writes);

  await run((actions) =>
    Promise.all([actions.removePassageMark(passage.cfiRange), actions.removePassageMark(passage.cfiRange)]),
  );
  expect(store.rows()).toEqual([]);
  expect(marks.highlightOn(passage.cfiRange)).toBeNull();
  await run((actions) => actions.markPassage(passage, { style: "underline" }));
  expect(store.rows()[0]).toMatchObject({ style: "underline", color: "pink" });
  // The one mark removed is offered back, once; nothing failed.
  expect(app.screen.getAllByRole("status")).toHaveLength(1);
  expect(app.screen.getByRole("status").textContent).toStartWith("Mark removed");
});

test("a note just written, or just edited, can be edited again at once", async () => {
  const store = storeKeepsAnnotations(app.native);
  const written: StoredRow[] = [];
  const shown = openBook();
  const marksRef = {
    current: {
      ...shown,
      created: (row: StoredRow) => void written.push(row),
      changed: (row: StoredRow) => void written.push(row),
    } as typeof shown,
  };
  const { run } = await reader({ marksRef, selection });
  await run((actions) => actions.handleAddNote());
  await run((actions) => actions.noteEditor.setText("one"));
  await run((actions) => actions.noteEditor.done());
  for (const text of ["two", "three"]) {
    await run((actions) => actions.handleAddNote());
    const note = written.at(-1)!;
    if (note.type !== "note") throw new Error("the note was not shown");
    await run((actions) => actions.noteEditor.edit(note));
    await run((actions) => actions.noteEditor.setText(text));
    await run((actions) => actions.noteEditor.done());
    expect(noteOpen()).toBeNull();
  }
  expect(app.screen.queryByRole("status") === null).toBe(true);
  expect(store.rows()).toEqual([expect.objectContaining({ type: "note", content: "three" })]);
  expect(written.at(-1)).toEqual(store.rows()[0]!);
});

test("a mark the store refuses keeps the selection, and says why", async () => {
  app.native.fail("commit_events", "db/locked", "database is locked");
  const { told, run } = await reader({ selection });
  await run((actions) => actions.handleHighlight());
  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn’t save the highlight");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(told).toEqual([]);
});

test("asking about a passage takes it to the conversation, from every surface", async () => {
  const passage = { kind: "selection", text: selection.text, cfiRange: selection.cfiRange, chapterHref: "one.xhtml" };
  const fromSelection = await reader({ selection });
  await fromSelection.run((actions) => actions.handleAskAI());
  expect(asked()).toMatchObject({ bookId: "dune", attachment: passage });
  expect(fromSelection.told).toEqual(["cleared"]);

  getDefaultStore().set(askAiRequestAtom, null);
  const mark = await reader({ activeAnnotation: { highlight: stored("h1"), anchorRect: selection.anchorRect } });
  await mark.run((actions) => actions.handleAskAIAboutAnnotation());
  expect(asked()).toMatchObject({ attachment: passage });
  expect(mark.told).toEqual([["active", null]]);

  getDefaultStore().set(askAiRequestAtom, null);
  const reading = await reader({ textUnitNavigator: { current: unit, position: null } });
  await reading.run((actions) => actions.handleNavigatorAskAI());
  expect(asked()).toMatchObject({ attachment: { text: unit.text, cfiRange: unit.cfiRange, chapterHref: "one.xhtml" } });
});

test("a note opens on the unit being read, the mark tapped or the words selected", async () => {
  const reading = await reader({ textUnitNavigator: { current: unit, position: null } });
  await reading.run((actions) => actions.handleNavigatorAddNote());
  expect(noteOpen()).toBe("Noting: I must not fear.");
  await reading.run((actions) => actions.noteEditor.done());
  expect(noteOpen()).toBeNull();

  const mark = await reader({ activeAnnotation: { highlight: stored("h1"), anchorRect: selection.anchorRect } });
  await mark.run((actions) => actions.handleAddNoteForAnnotation());
  expect(noteOpen()).toBe("Noting: Fear is the mind-killer.");
  // The mark's menu gives way to the card.
  expect(mark.told).toContainEqual(["active", null]);
  await mark.run((actions) => actions.noteEditor.done());

  const selected = await reader({ selection });
  await selected.run((actions) => actions.handleAddNote());
  expect(noteOpen()).toBe("Noting: Fear is the mind-killer.");
});

test("with nothing selected, tapped or being read, no action does anything", async () => {
  const { told, run } = await reader();
  await run((actions) => actions.handleHighlight());
  await run((actions) => actions.handleAddNote());
  await run((actions) => actions.handleAskAI());
  await run((actions) => actions.handleLookUp());
  await run((actions) => actions.handleRecolorAnnotation("pink"));
  await run((actions) => actions.handleRemoveAnnotation());
  await run((actions) => actions.handleAddNoteForAnnotation());
  await run((actions) => actions.handleAskAIAboutAnnotation());
  await run((actions) => actions.handleNavigatorMark("underline"));
  await run((actions) => actions.handleNavigatorAddNote());
  await run((actions) => actions.handleNavigatorAskAI());
  await run((actions) => actions.handleNavigatorLookUp());
  expect(told).toEqual([]);
  expect(asked()).toBeNull();
  expect(noteOpen()).toBeNull();
  expect(app.screen.queryByRole("status") === null).toBe(true);
  let actions!: Actions;
  await run((current) => (actions = current));
  for (const source of ["selection", "annotation", "navigator"] as const) {
    expect(actions.pluginInputForSource(source)).toBeNull();
    expect(actions.systemTextPassageFor(source)).toBeNull();
  }
});

test("the unit being read is marked as it stands", async () => {
  const store = storeKeepsAnnotations(app.native);
  const { marks, run } = await reader({ textUnitNavigator: { current: unit, position: null } });
  await run((actions) => actions.handleNavigatorMark("underline"));
  expect(store.committed).toEqual([
    {
      type: "highlight.created",
      payload: expect.objectContaining({ text: unit.text, anchor: unit.cfiRange, style: "underline" }),
    },
  ]);
  expect(marks.highlightOn(unit.cfiRange)).toMatchObject({ style: "underline" });
});

test("while a removed book is not kept, marks and notes wait and say why", async () => {
  const { told, run } = await reader({ selection, marksPaused: true });
  await run((actions) => actions.handleHighlight());
  await run((actions) => actions.handleAddNote());
  const toasts = await app.screen.findAllByRole("status");
  expect(toasts.at(-1)!.textContent).toContain("Keep this book on this device to add highlights, notes and bookmarks");
  expect(told).toEqual([]);
  expect(noteOpen()).toBeNull();
});

test("looking a word up runs the dictionary plugin on the passage, with the words around it", async () => {
  const looked: unknown[] = [];
  const plugin = registerSelectionActionContribution({
    key: "dictionary:lookup",
    pluginId: "dictionary",
    pluginName: "Dictionary",
    id: "lookup",
    title: { default: "Look up" },
    role: "lookup",
    run: (input) => void looked.push(input),
  });
  try {
    const { told, run } = await reader({ selection });
    await run((actions) => actions.handleLookUp());
    await eventually(() => expect(looked).toHaveLength(1));
    expect(looked[0]).toMatchObject({
      text: selection.text,
      context: selection.context,
      source: "selection",
      book: { id: "dune", title: "Dune", author: "Frank Herbert" },
    });
    expect(told).toEqual(["cleared"]);
    const reading = await reader({ textUnitNavigator: { current: unit, position: null } });
    await reading.run((actions) => actions.handleNavigatorLookUp());
    await eventually(() => expect(looked).toHaveLength(2));
    expect(looked[1]).toMatchObject({ text: unit.text, source: "navigator" });
  } finally {
    await act(async () => plugin.dispose());
  }
});

test("a tapped mark takes a new color, which new marks then use, and can be removed", async () => {
  const store = storeKeepsAnnotations(app.native, [stored("h1", { style: "underline" })]);
  const { told, marks, run } = await reader(
    { activeAnnotation: { highlight: stored("h1"), anchorRect: selection.anchorRect } },
    store.rows(),
  );
  await run((actions) => actions.handleRecolorAnnotation("pink"));
  expect(getDefaultMarkColor()).toBe("pink");
  expect(store.committed).toEqual([{ type: "highlight.recolored", payload: { highlightId: "h1", color: "pink" } }]);
  expect(looks(marks.highlight("h1")!)).toEqual({ id: "h1", style: "underline", color: "pink" });
  expect(told).toEqual([["active", null]]);
  await run((actions) => actions.handleRemoveAnnotation());
  expect(store.rows()).toEqual([]);
  expect(marks.highlight("h1")).toBeNull();
});

test("a change to a mark another device changed first is refused, closes its menu and says why", async () => {
  storeKeepsAnnotations(app.native, [stored("h1", { color: "blue" })]);
  const { told, marks, run } = await reader(
    { activeAnnotation: { highlight: stored("h1"), anchorRect: selection.anchorRect } },
    // The page still shows it as it was before that.
    [{ ...stored("h1"), revision: `ann1:${"f".repeat(64)}` }],
  );
  await run((actions) => actions.handleRecolorAnnotation("pink"));
  expect((await app.screen.findByRole("status")).textContent).toContain("Couldn’t update the highlight");
  await run((actions) => actions.handleRemoveAnnotation());
  await eventually(() =>
    expect(app.screen.getAllByRole("status").some(({ textContent }) => textContent!.includes("Couldn’t delete"))).toBe(
      true,
    ),
  );
  expect(marks.highlight("h1")).not.toBeNull();
  expect(told).toEqual([
    ["active", null],
    ["active", null],
  ]);
});

test("a mark removed from its menu, and a note deleted from its card, are on the page again with Undo", async () => {
  const mark = stored("h1", { color: "blue", updatedAt: "2026-12-20T11:00:00.000Z" });
  const note = {
    ...stored("n1"),
    type: "note",
    content: "Say this before the test.",
  } as unknown as Extract<StoredRow, { type: "note" }>;
  const store = storeKeepsAnnotations(app.native, [mark, note]);
  const { marks, run } = await reader({}, [mark, note]);
  const undo = async (title: string, quote: string) => {
    const notice = await app.screen.findByRole("status");
    expect(notice.textContent).toContain(title);
    expect(notice.textContent).toContain(quote);
    await app.user.click(app.within(notice).getByRole("button", { name: "Undo" }));
    await eventually(() => expect(app.screen.queryByRole("status")).toBeNull());
  };

  await run((actions) => actions.removePassageMark(mark.cfiRange!));
  expect(marks.highlight("h1")).toBeNull();
  await undo("Mark removed", "Fear is the mind-killer.");
  await eventually(() => expect(marks.highlight("h1")).not.toBeNull());
  // The same mark, made and last changed when it was.
  const { revision: _was, ...kept } = mark;
  expect(store.rows().find((row) => row.id === "h1")).toMatchObject(kept);

  await run((actions) => actions.noteEditor.remove(note));
  await undo("Note deleted", "Say this before the test.");
  await eventually(() => expect(store.rows().find((row) => row.id === "n1")).toMatchObject({ createdAt: at }));
});

test("a passage marked again before Undo keeps the one mark it has", async () => {
  const mark = stored("h1", { color: "blue" });
  const store = storeKeepsAnnotations(app.native, [mark]);
  const { run } = await reader({}, [mark]);
  await run((actions) => actions.removePassageMark(mark.cfiRange!));
  const notice = await app.screen.findByRole("status");
  await run((actions) =>
    actions.markPassage(
      { text: mark.text, cfiRange: mark.cfiRange, chapterHref: mark.chapterHref },
      { style: "underline" },
    ),
  );
  await app.user.click(app.within(notice).getByRole("button", { name: "Undo" }));
  await eventually(() => expect(app.screen.queryByRole("status")).toBeNull());
  expect(store.rows()).toHaveLength(1);
  expect(store.rows()[0]).toMatchObject({ style: "underline" });
});

test("one passage's mark, taken off again and again, is offered back once", async () => {
  const mark = stored("h1", { color: "blue" });
  const store = storeKeepsAnnotations(app.native, [mark]);
  const { run } = await reader({}, [mark]);
  await run((actions) => actions.removePassageMark(mark.cfiRange!));
  await app.screen.findByRole("status");
  await run((actions) =>
    actions.markPassage(
      { text: mark.text, cfiRange: mark.cfiRange, chapterHref: mark.chapterHref },
      { style: "underline" },
    ),
  );
  await run((actions) => actions.removePassageMark(mark.cfiRange!));
  await eventually(() => expect(store.rows()).toHaveLength(0));
  // The one that is left brings back the mark as it was last.
  await app.user.click(await app.screen.findByRole("button", { name: "Undo" }));
  await eventually(() => expect(store.rows()).toHaveLength(1));
  expect(store.rows()[0]).toMatchObject({ style: "underline" });
});
