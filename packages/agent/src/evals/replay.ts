/**
 * Replay: ask the current agent the reader's real questions again.
 *
 * A real trace's question, selection and book are durable; its answer is not —
 * it came from whatever prompt and tools the app had that day, and most were
 * stored without their tool steps. Replaying puts each question to today's
 * agent on the app's headless host, so error analysis reads the system as it
 * is, with complete traces.
 *
 * A trace is replayable when its book thread's file is one of the eval books
 * (same sha256 as the fixture) and it carries a selection: the selection's
 * chapter href and its unique place in that chapter give the reading position,
 * which the app does not store per message. Everything else is reported as
 * skipped with the reason, never approximated.
 *
 * What a replay does not reproduce, recorded in its suite metadata:
 * - history: each question runs as a fresh one-turn thread. Seeding the old
 *   turns would put the old answers' style in front of the new agent, and
 *   seeded turns without a summary take the legacy-adoption path, not the
 *   reader's live thread.
 * - profile and memories: empty. The reader's own were not copied.
 * - progress: the reader is assumed to be exactly at the end of the selection.
 */
import { defineAgentEvalScenario, type AgentEvalScenario } from "./agent-harness";
import { realBook, realBookSlugs, type RealBookFixture } from "./book-fixtures";
import { chapterProgressPercent, selectionCursor } from "./suites/realbook/question-factories";
import type { RealTrace } from "./trace-dataset";
import type { EvalSuite, JsonObject } from "./types";

export const REPLAY_SUITE_ID = "replay";

export type ReplaySkipReason =
  | "global-thread"
  | "book-file-absent"
  | "book-not-on-host"
  | "no-selection"
  | "selection-chapter-unknown"
  | "selection-not-unique"
  | "junk";

export interface ReplaySkip {
  traceId: string;
  reason: ReplaySkipReason;
  bookTitle?: string;
}

export interface ReplayPlan {
  suite: EvalSuite<AgentEvalScenario>;
  /** Merged into the bundle's plan metadata; `eval:traces` reads it back. */
  definitionMetadata: JsonObject;
  skipped: ReplaySkip[];
}

/** The scenario id of a replayed trace: the message id, stable across replays. */
export function replayScenarioId(trace: RealTrace): string {
  return trace.id.replace(/^real:/, "msg-");
}

function fixtureByContentVersion(): Map<string, RealBookFixture> {
  return new Map(
    realBookSlugs().map((slug) => {
      const fixture = realBook(slug);
      return [fixture.epub().contentVersion, fixture] as const;
    }),
  );
}

type Located = { fixture: RealBookFixture; chapterIndex: number; selection: string };

function locate(trace: RealTrace, fixtures: Map<string, RealBookFixture>): Located | ReplaySkipReason {
  if (trace.signals.junk) return "junk";
  if (trace.scope !== "book") return "global-thread";
  if (!trace.bookFileSha256) return "book-file-absent";
  const fixture = fixtures.get(`sha256:${trace.bookFileSha256}`);
  if (!fixture) return "book-not-on-host";
  // The last selection is where the reader was when they sent the message.
  const selection = trace.query.selections[trace.query.selections.length - 1];
  if (!selection) return "no-selection";
  const chapters = fixture.epub().chapters;
  const chapterIndex = chapters.findIndex(
    (chapter) => !!selection.chapterHref && chapter.hrefs?.includes(selection.chapterHref),
  );
  if (chapterIndex < 0) return "selection-chapter-unknown";
  const text = chapters[chapterIndex]!.text;
  const at = text.indexOf(selection.text);
  if (at < 0 || text.indexOf(selection.text, at + 1) >= 0) return "selection-not-unique";
  return { fixture, chapterIndex, selection: selection.text };
}

export function buildReplayPlan(traces: readonly RealTrace[], dataset: { id: string; dir: string }): ReplayPlan {
  const fixtures = fixtureByContentVersion();
  const skipped: ReplaySkip[] = [];
  const scenarios: AgentEvalScenario[] = [];
  for (const trace of traces) {
    const located = locate(trace, fixtures);
    if (typeof located === "string") {
      skipped.push({ traceId: trace.id, reason: located, ...(trace.bookTitle ? { bookTitle: trace.bookTitle } : {}) });
      continue;
    }
    const { fixture, chapterIndex, selection } = located;
    const cursor = selectionCursor(fixture, chapterIndex, selection);
    const progress = Math.max(chapterProgressPercent(fixture, chapterIndex), Math.round(cursor.bookProgress * 100));
    scenarios.push(
      defineAgentEvalScenario({
        id: replayScenarioId(trace),
        description: trace.query.text.slice(0, 120),
        tags: ["replay", fixture.spec.slug, "book", "selection"],
        scope: { kind: "book", bookId: fixture.bookId },
        seed: { ...fixture.seed(progress), chapterDigests: fixture.digestsSeed(chapterIndex) },
        seedSummary: fixture.seedSummary(progress),
        turns: [
          {
            text: trace.query.text,
            attachments: trace.query.selections.map((entry) => ({ text: entry.text })),
            readingCursor: cursor,
          },
        ],
        criteria: { replayOf: trace.id, askedAt: trace.createdAt, chapterIndex },
      }),
    );
  }
  return {
    suite: {
      id: REPLAY_SUITE_ID,
      displayName: "Replayed reader questions",
      code: "R",
      description: `The reader's real questions from ${dataset.id}, asked again of the current agent.`,
      scenarios,
    },
    definitionMetadata: {
      replay: {
        dataset: dataset.id,
        datasetDir: dataset.dir,
        replayed: scenarios.length,
        skipped: skipped.length,
        history: "none",
        profile: "empty",
        memories: "empty",
        position: "end of the selection",
      },
    },
    skipped,
  };
}
