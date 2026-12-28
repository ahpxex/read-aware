import { expect, test } from "bun:test";
import type { Highlight, Note, Observed } from "@/features/annotations/lib/annotation-types";
import { emitAppEvent } from "@/platform/app-events";
import { storeKeepsAnnotations } from "@tests/helpers/annotation-store";
import { eventually } from "@tests/helpers/eventually";
import { installNativeShell } from "@tests/helpers/native-shell";
import type { FoliateAnnotation, FoliateView } from "./foliate-engine";
import { createReaderAnnotationMarks, observeReaderAnnotations } from "./observe-reader-annotations";

const base = {
  bookId: "book",
  chapterHref: "chapter",
  text: "text",
  createdAt: "now",
  updatedAt: "now",
  revision: "ann1:first",
};
const highlight = (id: string, cfiRange: string, bookId = "book"): Observed<Highlight> => ({
  ...base,
  bookId,
  type: "highlight",
  color: "yellow",
  id,
  cfiRange,
});

function fixture() {
  const added: string[] = [],
    deleted: string[] = [],
    changes: string[][] = [];
  const highlights = { current: [] as Observed<Highlight>[] },
    notes = { current: [] as Observed<Note>[] };
  const marks = createReaderAnnotationMarks(
    "book",
    {
      addAnnotation: async (item: FoliateAnnotation) => {
        added.push(item.value);
        return undefined;
      },
      deleteAnnotation: async (item: FoliateAnnotation) => {
        deleted.push(item.value);
        return undefined;
      },
    },
    highlights,
    notes,
    (items) => changes.push(items.map((item) => item.id)),
  );
  return { marks, added, deleted, changes, highlights };
}

test("a mark just made is drawn at once and the next snapshot does not repaint it", async () => {
  const f = fixture();
  await f.marks.show([highlight("old", "a")]);
  f.added.length = 0;

  await f.marks.created(highlight("new", "b"));
  expect(f.added).toEqual(["b"]);
  expect(f.highlights.current.map((item) => item.id)).toEqual(["new", "old"]);
  expect(f.changes.at(-1)).toEqual(["new", "old"]);

  await f.marks.show([highlight("new", "b"), highlight("old", "a")]);
  expect(f.added).toEqual(["b"]);
  expect(f.deleted).toEqual([]);
});

test("the observer stays the authority over what the reader wrote", async () => {
  const f = fixture();
  await f.marks.created(highlight("new", "b"));
  await f.marks.show([]);
  expect(f.deleted).toEqual(["b"]);
  expect(f.highlights.current).toEqual([]);
});

test("a mark the observer listed first is not replaced by its own creation's read", async () => {
  const f = fixture();
  // Another device recolored it between the two reads.
  await f.marks.show([{ ...highlight("h", "a"), color: "pink", revision: "ann1:second" }]);
  await f.marks.created(highlight("h", "a"));
  expect(f.marks.highlight("h")).toMatchObject({ color: "pink", revision: "ann1:second" });
});

test("a change is drawn at once and is where the next one starts; a removed mark is gone without a snapshot", async () => {
  const f = fixture();
  await f.marks.created(highlight("h", "a"));
  await f.marks.changed({ ...highlight("h", "a"), color: "blue", revision: "ann1:second" });
  expect(f.highlights.current.map((item) => item.color)).toEqual(["blue"]);
  expect(f.added).toEqual(["a", "a"]);
  expect(f.marks.highlightOn("a")).toMatchObject({ id: "h", revision: "ann1:second" });

  await f.marks.removed("h");
  expect(f.deleted).toEqual(["a"]);
  expect(f.marks.highlightOn("a")).toBeNull();
  // One that was removed meanwhile does not come back with a late change.
  await f.marks.changed(highlight("h", "a"));
  expect(f.marks.highlight("h")).toBeNull();
});

test("another book's rows are ignored, and a session left behind changes its own rows without drawing", async () => {
  const f = fixture();
  await f.marks.created(highlight("h", "a"));
  await f.marks.created(highlight("elsewhere", "z", "other-book"));
  expect(f.marks.highlight("elsewhere")).toBeNull();
  f.marks.lifetime.abort();
  await f.marks.created(highlight("late", "y"));
  expect(f.highlights.current.map((item) => item.id)).toEqual(["h"]);
  expect(f.added).toEqual(["a"]);
  // A press still waiting its turn finds what the one before it left.
  expect(f.marks.highlightOn("y")).toMatchObject({ id: "late" });
});

test("asked passages and annotations repaint one after another, each from what the last drew", async () => {
  const f = fixture();
  const asked = { type: "asked" as const, id: "passage:q", cfiRange: "q", text: "q", chapterHref: null };
  // Both sources change at once: the second repaint starts from the first's result.
  await Promise.all([f.marks.show([highlight("h", "a")]), f.marks.showAsked([asked])]);
  expect(f.added).toEqual(["a", "q"]);
  await f.marks.showAsked([]);
  expect(f.deleted).toEqual(["q"]);
  await f.marks.show([highlight("h", "a")]);
  expect(f.added).toEqual(["a", "q"]);
});

test("a read of the book's marks that fails keeps the ones on the page", async () => {
  const native = installNativeShell().answer("ai_chat_book_threads", { messages: [], marks: [] });
  const store = storeKeepsAnnotations(native, [highlight("h", "a")]);
  const highlights = { current: [] as Observed<Highlight>[] };
  let shown = 0;
  const view = { addAnnotation: async () => undefined, deleteAnnotation: async () => undefined };
  const session = observeReaderAnnotations(
    "book",
    view as unknown as FoliateView,
    highlights,
    { current: [] },
    () => {
      shown += 1;
    },
    { current: [] },
  );
  try {
    await eventually(() => expect(highlights.current.map(({ id }) => id)).toEqual(["h"]));
    native.fail("annotations_list", "db/locked", "database is locked");
    const reads = native.callsTo("annotations_list").length;
    emitAppEvent("projections-invalidated", { source: "remote" });
    await eventually(() => expect(native.callsTo("annotations_list").length).toBeGreaterThan(reads));
    await Bun.sleep(0);
    expect(highlights.current).toEqual(store.rows() as Observed<Highlight>[]);
    expect(shown).toBe(1);
  } finally {
    session.dispose();
    native.restore();
  }
});
