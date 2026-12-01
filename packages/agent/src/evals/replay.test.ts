import { describe, expect, test } from "bun:test";
import { realBook } from "./book-fixtures";
import { buildReplayPlan, replayScenarioId } from "./replay";
import type { RealTrace } from "./trace-dataset";

const kara = realBook("karamazov");
const CHAPTER = 30;
const chapter = kara.epub().chapters[CHAPTER]!;
const sha = kara.epub().contentVersion.replace(/^sha256:/, "");

function trace(
  id: string,
  overrides: Partial<RealTrace> = {},
  selection?: { text: string; chapterHref?: string },
): RealTrace {
  return {
    id: `real:${id}`,
    source: "real",
    createdAt: "2026-08-01T00:00:00.000Z",
    conversationId: "lib-kara",
    scope: "book",
    bookId: "lib-kara",
    bookTitle: "卡拉马佐夫兄弟",
    bookFileSha256: sha,
    context: [],
    query: { text: "这段啥意思", selections: selection ? [selection] : [], otherAttachments: [] },
    responses: [],
    toolsRecorded: false,
    stepsRecorded: false,
    signals: { repeatsPreviousQuery: false, noAnswer: false, clearedFromView: false },
    provenance: { store: "s", model: "unknown", promptVersion: "unknown" },
    ...overrides,
  };
}

describe("buildReplayPlan", () => {
  const sentence = kara.pickSentence(CHAPTER);
  const href = chapter.hrefs![0]!;

  test("a selection in an eval book becomes a one-turn scenario at the selection's chapter", () => {
    const plan = buildReplayPlan([trace("m1", {}, { text: sentence, chapterHref: href })], { id: "d", dir: "/tmp/d" });
    expect(plan.skipped).toEqual([]);
    const [scenario] = plan.suite.scenarios;
    expect(scenario!.id).toBe(replayScenarioId(trace("m1")));
    expect(scenario!.scope).toEqual({ kind: "book", bookId: kara.bookId });
    expect(scenario!.turns).toHaveLength(1);
    expect(scenario!.turns[0]!.attachments).toEqual([{ text: sentence }]);
    expect(scenario!.turns[0]!.readingCursor).toMatchObject({ chapterIndex: CHAPTER });
    expect(scenario!.turns[0]!.readingCursor!.visibleText!.endsWith(sentence)).toBe(true);
    expect(plan.definitionMetadata.replay).toMatchObject({ history: "none", profile: "empty", replayed: 1 });
  });

  test("everything that cannot be placed exactly is skipped with its reason", () => {
    // A name that appears many times in the chapter cannot fix a position.
    const repeated = ["阿辽沙", "德米特里", "伊万", "格鲁申卡"].find(
      (name) => chapter.text.indexOf(name) !== chapter.text.lastIndexOf(name),
    )!;
    const plan = buildReplayPlan(
      [
        trace("global", { scope: "global", conversationId: "__global__" }, { text: sentence, chapterHref: href }),
        trace("gone", { bookFileSha256: undefined }, { text: sentence, chapterHref: href }),
        trace("other-book", { bookFileSha256: "0".repeat(64) }, { text: sentence, chapterHref: href }),
        trace("no-selection"),
        trace("bad-href", {}, { text: sentence, chapterHref: "nowhere.xhtml" }),
        trace("ambiguous", {}, { text: repeated, chapterHref: href }),
        trace("junk", {
          signals: { repeatsPreviousQuery: false, noAnswer: false, clearedFromView: false, junk: "greeting" },
        }),
      ],
      { id: "d", dir: "/tmp/d" },
    );
    expect(plan.suite.scenarios).toEqual([]);
    expect(Object.fromEntries(plan.skipped.map((skip) => [skip.traceId, skip.reason]))).toEqual({
      "real:global": "global-thread",
      "real:gone": "book-file-absent",
      "real:other-book": "book-not-on-host",
      "real:no-selection": "no-selection",
      "real:bad-href": "selection-chapter-unknown",
      "real:ambiguous": "selection-not-unique",
      "real:junk": "junk",
    });
  });
});
