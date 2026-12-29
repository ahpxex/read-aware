import { describe, expect, test } from "bun:test";
import type { FoliateAnnotation, FoliateView } from "./foliate-engine";
import type { Highlight, Note } from "@/features/annotations/lib/annotation-types";
import {
  applyNavigatorHighlight,
  markLines,
  navigatorLineBox,
  noteOverlayKey,
  reconcileAnnotationMarks,
  removeNavigatorHighlight,
} from "./highlight-renderer";

function recordingView() {
  const added: FoliateAnnotation[] = [];
  const removed: FoliateAnnotation[] = [];
  const view = {
    addAnnotation: async (annotation: FoliateAnnotation) => {
      added.push(annotation);
      return undefined;
    },
    deleteAnnotation: async (annotation: FoliateAnnotation) => {
      removed.push(annotation);
    },
  } as unknown as FoliateView;
  return { view, added, removed };
}

describe("navigator overlay identity", () => {
  test("uses a render key distinct from the shared CFI anchor", () => {
    const { view, added } = recordingView();
    const cfiRange = "epubcfi(/6/4!/4/2:0,/4/2:12)";

    applyNavigatorHighlight(view, cfiRange, "#faf9f6");

    expect(added).toEqual([
      {
        value: cfiRange,
        overlayKey: `read-aware:navigator:${cfiRange}`,
        style: "navigator",
        color: "#faf9f6",
      },
    ]);
  });

  test("removes that independent layer without deleting the saved annotation", () => {
    const { view, removed } = recordingView();
    const cfiRange = "epubcfi(/6/4!/4/2:0,/4/2:12)";

    removeNavigatorHighlight(view, cfiRange);

    expect(removed).toEqual([
      {
        value: cfiRange,
        overlayKey: `read-aware:navigator:${cfiRange}`,
      },
    ]);
  });
});

describe("navigator indicator geometry", () => {
  test("adds vertical breathing room without crossing into adjacent text", () => {
    expect(navigatorLineBox({ left: 389.5, top: 1786, width: 646, height: 25 }, 2)).toEqual({
      x: 389.5,
      y: 1784,
      width: 646,
      height: 29,
    });
  });

  test("keeps the inline axis exact in vertical text too", () => {
    expect(navigatorLineBox({ left: 389.5, top: 1786, width: 25, height: 646 }, 2, "vertical-rl")).toEqual({
      x: 387.5,
      y: 1786,
      width: 29,
      height: 646,
    });
  });
});

describe("lines under marked words", () => {
  const box = { left: 100, top: 200, right: 300, bottom: 221, width: 200, height: 21 };

  test("run past the text's box, never through its letters", () => {
    expect(markLines([box], 1.25)).toEqual([{ x1: 100.75, y1: 222.25, x2: 299.25, y2: 222.25 }]);
  });

  test("run beside a vertical column, along its whole length", () => {
    const column = { left: 100, top: 200, right: 121, bottom: 400, width: 21, height: 200 };
    for (const writingMode of ["vertical-rl", "vertical-lr"]) {
      expect(markLines([column], 1.25, writingMode)).toEqual([{ x1: 122.25, y1: 200.75, x2: 122.25, y2: 399.25 }]);
    }
  });

  test("leave out boxes with nothing in them", () => {
    expect(
      markLines(
        [
          { ...box, width: 0 },
          { ...box, height: 0 },
        ],
        1.25,
      ),
    ).toEqual([]);
  });
});

describe("note marks beside highlights", () => {
  const at = "2026-11-16T12:00:00.000Z";
  const note = (id: string, cfiRange: string): Note => ({
    id,
    bookId: "b",
    type: "note",
    text: "t",
    content: "c",
    cfiRange,
    chapterHref: null,
    createdAt: at,
    updatedAt: at,
  });
  const highlight = (id: string, cfiRange: string): Highlight => ({
    id,
    bookId: "b",
    type: "highlight",
    color: "yellow",
    style: "underline",
    text: "t",
    cfiRange,
    chapterHref: null,
    createdAt: at,
    updatedAt: at,
  });
  const reconcile = async (previous: Array<Highlight | Note>, next: Array<Highlight | Note>) => {
    const { view, added, removed } = recordingView();
    await reconcileAnnotationMarks(view, previous, next, new AbortController().signal, (error) => {
      throw error;
    });
    return {
      added: added.map((mark) => `${mark.style}:${mark.overlayKey ?? mark.value}`),
      removed: removed.map((mark) => mark.overlayKey ?? mark.value),
    };
  };

  test("a noted passage shows its dashed line on a layer of its own", async () => {
    expect((await reconcile([], [note("n", "A")])).added).toEqual([`note:${noteOverlayKey("A")}`]);
  });

  test("on an underlined passage the underline itself turns dashed — one line, not two", async () => {
    const { added } = await reconcile([], [highlight("h", "A"), note("n", "A")]);
    expect(added).toEqual(["noted-underline:A"]);
  });

  test("a highlight's fill keeps its notes' own dashed line", async () => {
    const { added } = await reconcile([], [{ ...highlight("h", "A"), style: "highlight" }, note("n", "A")]);
    expect(added).toEqual(["highlight:A", `note:${noteOverlayKey("A")}`]);
  });

  test("a note over part of an underlined passage runs below its line, and beside the text once that is gone", async () => {
    const underlined = highlight("h", "epubcfi(/6/4!/4/2,/1:0,/1:20)");
    const overlapping = note("n", "epubcfi(/6/4!/4/2,/1:12,/3:5)");
    const key = noteOverlayKey(overlapping.cfiRange!);
    expect((await reconcile([overlapping], [underlined, overlapping])).added).toEqual([
      `underline:${underlined.cfiRange}`,
      `note-below-underline:${key}`,
    ]);
    expect(await reconcile([underlined, overlapping], [overlapping])).toEqual({
      added: [`note:${key}`],
      removed: [underlined.cfiRange!],
    });
  });

  test("a note that only meets an underline, or overlaps a highlight, keeps its line by the text", async () => {
    const before = "epubcfi(/6/4!/4/2,/1:0,/1:12)";
    const after = note("n", "epubcfi(/6/4!/4/2,/1:12,/1:20)");
    const inAnotherSection = note("m", "epubcfi(/6/6!/4/2,/1:0,/1:12)");
    const { added } = await reconcile([], [highlight("h", before), after, inAnotherSection]);
    expect(added.slice(1).map((mark) => mark.split(":")[0])).toEqual(["note", "note"]);
    const covered = await reconcile([], [{ ...highlight("h", before), style: "highlight" }, note("k", before)]);
    expect(covered.added[1]).toStartWith("note:");
  });

  test("removing the last note turns the underline solid again; removing the underline brings back the note's line", async () => {
    expect(await reconcile([highlight("h", "A"), note("n", "A")], [highlight("h", "A")])).toEqual({
      added: ["underline:A"],
      removed: [],
    });
    expect(await reconcile([highlight("h", "A"), note("n", "A")], [note("n", "A")])).toEqual({
      added: [`note:${noteOverlayKey("A")}`],
      removed: ["A"],
    });
  });

  test("two notes on one passage share one line, which stays until the last is gone", async () => {
    const both = [note("n1", "A"), note("n2", "A")];
    expect((await reconcile([], both)).added).toEqual([`note:${noteOverlayKey("A")}`]);
    expect((await reconcile(both, [note("n2", "A")])).removed).toEqual([]);
    expect(await reconcile([note("n2", "A")], [])).toEqual({ added: [], removed: [noteOverlayKey("A")] });
  });
});
