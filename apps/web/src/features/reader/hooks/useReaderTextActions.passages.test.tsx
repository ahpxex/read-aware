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
import type { Highlight } from "@/features/annotations";
import { DEFAULT_COLOR_KEY, getDefaultMarkColor } from "@/features/annotations/lib/annotation-prefs";
import { registerSelectionActionContribution } from "@/features/plugins/state/plugin-store";
import type { LibraryBook } from "@/features/library";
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
const stored = (id: string, patch: Partial<Highlight> = {}): Highlight => ({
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

/** The actions of a reader with nothing chosen but what `options` gives. */
async function reader(options: Partial<Options> = {}) {
  const told: unknown[] = [];
  let actions!: Actions;
  function Reader() {
    actions = useReaderTextActions({
      selectedBook: dune,
      selection: null,
      activeAnnotation: null,
      setActiveAnnotation: (value) => told.push(["active", value]),
      textUnitNavigator: { current: null, position: null },
      clearSelection: () => told.push("cleared"),
      currentChapterHrefRef: { current: "one.xhtml" },
      onMarkSaved: (mark) => told.push(["saved", mark.id]),
      ...options,
    });
    return <p>{actions.noteEditor.isOpen ? `Noting: ${actions.noteEditor.target?.text}` : "No note open"}</p>;
  }
  await app.render(<Reader />);
  return {
    told,
    run: (action: (actions: Actions) => unknown) =>
      act(async () => {
        await action(actions);
      }),
  };
}
function committed() {
  const commits = app.native.callsTo("commit_events") as Array<{ events: Array<{ type: string; payload: unknown }> }>;
  return commits.flatMap((commit) => commit.events.map((event) => [event.type, event.payload]));
}
/** The store takes a new mark and reads it back. */
const storeTakesMarks = () =>
  app.native.answer("commit_events", { appended: 1, applied: 1 }).answer("annotation_get", ({ id }: { id: string }) => {
    // Read back on its own, a mark comes without the token its list read gives.
    const { revision: _, ...mark } = stored(id);
    return mark;
  });
const asked = () => getDefaultStore().get(askAiRequestAtom);
const noteOpen = () => app.screen.queryByText(/^Noting:/)?.textContent ?? null;

test("a selection is marked in the reader's last color, drawn at once, and let go", async () => {
  storeTakesMarks();
  const { told, run } = await reader({ selection });
  await run((actions) => actions.handleHighlight());
  await run((actions) => actions.handleUnderline());
  const passage = { bookId: "dune", anchor: selection.cfiRange, chapterHref: "one.xhtml", text: selection.text };
  await eventually(() =>
    expect(committed()).toEqual([
      ["highlight.created", expect.objectContaining({ ...passage, color: "green", style: "highlight" })],
      ["highlight.created", expect.objectContaining({ ...passage, color: "green", style: "underline" })],
    ]),
  );
  await eventually(() =>
    expect(told).toEqual([["saved", expect.any(String)], "cleared", ["saved", expect.any(String)], "cleared"]),
  );
});

test("a mark the store refuses keeps the selection, and says why", async () => {
  app.native.fail("commit_events", "db/locked", "database is locked");
  const { told, run } = await reader({ selection });
  await run((actions) => actions.handleHighlight());
  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn't save the highlight");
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
  storeTakesMarks();
  const { told, run } = await reader({ textUnitNavigator: { current: unit, position: null } });
  await run((actions) => actions.handleNavigatorMark("underline"));
  expect(committed()).toEqual([
    ["highlight.created", expect.objectContaining({ text: unit.text, anchor: unit.cfiRange, style: "underline" })],
  ]);
  expect(told).toEqual([["saved", expect.any(String)]]);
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
  app.native.answer("annotations_commit", { atomic: true, changes: [{ annotationId: "h1", revision: null }] });
  const { told, run } = await reader({
    activeAnnotation: { highlight: stored("h1"), anchorRect: selection.anchorRect },
  });
  const changes = () =>
    (app.native.callsTo("annotations_commit") as Array<{ events: Array<{ type: string; payload: unknown }> }>).flatMap(
      ({ events }) => events.map(({ type, payload }) => [type, payload]),
    );
  await run((actions) => actions.handleRecolorAnnotation("pink"));
  expect(getDefaultMarkColor()).toBe("pink");
  expect(changes()).toEqual([["highlight.recolored", { highlightId: "h1", color: "pink" }]]);
  expect(told).toEqual([["active", null]]);
  await run((actions) => actions.handleRemoveAnnotation());
  expect(changes().at(-1)).toEqual(["highlight.removed", { highlightId: "h1" }]);
});

test("a change to a mark the store refuses closes its menu and says why", async () => {
  app.native.fail("annotations_commit", "annotations/conflict", "revision mismatch");
  const { told, run } = await reader({
    activeAnnotation: { highlight: stored("h1"), anchorRect: selection.anchorRect },
  });
  await run((actions) => actions.handleRecolorAnnotation("pink"));
  expect((await app.screen.findByRole("status")).textContent).toContain("Couldn't update the highlight");
  await run((actions) => actions.handleRemoveAnnotation());
  await eventually(() =>
    expect(app.screen.getAllByRole("status").some(({ textContent }) => textContent!.includes("Couldn't delete"))).toBe(
      true,
    ),
  );
  expect(told).toEqual([
    ["active", null],
    ["active", null],
  ]);
});
