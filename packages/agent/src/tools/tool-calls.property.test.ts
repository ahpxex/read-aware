/**
 * What holds for every agent tool, whatever a model passes it.
 *
 * Each tool runs in a small library of its own (testing/tool-world) with
 * arguments drawn from the schema it declares (testing/tool-arguments): half
 * as a model writes them, half as nobody would. A new tool is covered from the
 * day it is registered.
 *
 * Run longer with AGENT_TOOL_CASES=2000, and replay a reported failure with
 * AGENT_TOOL_SEED=<seed>. A failure prints its shrunk call; keep it as a named
 * test beside the tool it broke.
 */
import { describe, expect, setSystemTime, test } from "bun:test";
import fc from "fast-check";
import { argumentsFor, tokensOf, withTokens } from "../testing/tool-arguments";
import {
  callTool,
  createToolWorld,
  INTERNAL_IDS,
  NOBODY,
  NOVEL,
  SPOILER,
  type Answer,
  type ToolWorld,
} from "../testing/tool-world";
import { buildAgentTools } from "./registry";

const numRuns = Number(process.env.AGENT_TOOL_CASES ?? 40);
const seed = process.env.AGENT_TOOL_SEED ? Number(process.env.AGENT_TOOL_SEED) : undefined;
const runs = { numRuns, ...(seed === undefined ? {} : { seed }) };

/** More than any tool answers with: a book's whole contents list, or a chapter's stretch with its notes. */
const LONGEST_ANSWER = 60_000;
const HALF_A_CHARACTER = /\p{Surrogate}/u;
/** A memory is written beside whatever else the reply does; the host puts such writes in a row. */
const WRITES_IN_PARALLEL = new Set(["remember"]);
/** They take many books and say of each what came of it, so a stranger among them is in the answer. */
const ANSWERS_PER_BOOK = new Set(["look_up_book_metadata", "present_books"]);
/** Asking to read ahead, or turning the protection off, is how later chapters come within reach. */
const LIFTS_PROTECTION = new Set(["request_spoiler_access", "set_spoiler_protection"]);

const SCOPES = ["global", "book"] as const;
const toolsIn = (kind: (typeof SCOPES)[number]) => {
  const { scope, deps, state } = createToolWorld(kind);
  return buildAgentTools(scope, deps, state);
};
const answers = fc.constantFrom<Answer>("approve", "decline", "dismiss");

/** How many things of the reader's there are; a tool that makes one of these fewer destroyed something. */
const owned = ({ stores }: ToolWorld) => ({
  books: stores.books.length,
  collections: stores.collections.length,
  annotations: stores.annotations.length,
  bookmarks: stores.bookmarks.length,
  memories: stores.memories.filter((memory) => memory.status !== "forgotten").length,
  turns: [...stores.turns.values()].flat().length,
});

/** The values under any of `keys`, at any depth. */
function valuesAt(value: unknown, keys: ReadonlySet<string>): unknown[] {
  if (Array.isArray(value)) return value.flatMap((item) => valuesAt(item, keys));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]) => (keys.has(key) ? [item].flat() : valuesAt(item, keys)));
}
const NAMES_SOMETHING = new Set(["bookId", "bookIds", "collectionId", "threadId", "memoryId", "bookmarkId"]);

/** What of a call's arguments the tool goes by, where one argument makes another moot. */
const heeded = (args: unknown): unknown => {
  const { request, ...call } = args as { request?: { allBooks?: boolean }; action?: string };
  // `after` is where the last page ended, and a removed book keeps its history.
  if (request) return { ...request, after: undefined, ...(request.allBooks ? { bookId: undefined } : {}) };
  if (call.action === "create") return { ...call, collectionId: undefined };
  return call.action === "rename" ? { ...call, bookIds: undefined } : call;
};

for (const kind of SCOPES)
  describe(`in a ${kind} conversation`, () => {
    for (const { name, executionMode, ...tool } of toolsIn(kind)) {
      test(`${name} keeps the rules whatever it is asked`, async () => {
        await fc.assert(
          fc.asyncProperty(argumentsFor({ name, ...tool }), answers, async (call, answer) => {
            const world = createToolWorld(kind, { answer });
            const args = withTokens(call, await tokensOf(world)) as Record<string, unknown>;
            const asked = JSON.stringify(args);
            const before = world.snapshot();
            const had = owned(world);
            const { text, error } = await callTool(world, name, args);
            const changed = world.snapshot() !== before;

            // The model is told what went wrong, in words, and not where the code broke.
            if (error) {
              expect(error).not.toBeInstanceOf(TypeError);
              expect(error).not.toBeInstanceOf(RangeError);
              expect(error).not.toBeInstanceOf(SyntaxError);
              expect(error).not.toBeInstanceOf(ReferenceError);
              expect(error.message.trim()).not.toBe("");
              // "It failed" has to mean that nothing happened, or the model does it twice.
              expect(changed).toBe(false);
            } else {
              expect(text.length).toBeLessThanOrEqual(LONGEST_ANSWER);
              expect(text).not.toMatch(HALF_A_CHARACTER);
              expect(() => JSON.parse(text)).not.toThrow();
            }
            if (!LIFTS_PROTECTION.has(name) && kind === "book")
              expect(`${text ?? error?.message}`).not.toContain(SPOILER);

            // Something that does not exist is said not to exist, never answered as empty.
            if (!error && !ANSWERS_PER_BOOK.has(name))
              expect(valuesAt(heeded(args), NAMES_SOMETHING)).not.toContain(NOBODY);

            // What destroys something asks first, and a refusal is one.
            if (world.cards.length === 0) {
              const has = owned(world);
              for (const [what, count] of Object.entries(had))
                expect(has[what as keyof typeof has]).toBeGreaterThanOrEqual(count);
            } else if (answer !== "approve") expect(changed).toBe(false);

            // Calls of one reply run side by side unless a tool says it must not.
            if (changed && !WRITES_IN_PARALLEL.has(name)) expect(executionMode).toBe("sequential");

            // The reader's cards are in the reader's words.
            for (const card of world.cards) {
              const words = wordsOf(card);
              expect(words).not.toMatch(HALF_A_CHARACTER);
              for (const id of INTERNAL_IDS) if (!asked.includes(`"label":"${id}`)) expect(words).not.toContain(id);
            }
            expect(JSON.stringify(args)).toBe(asked);
          }),
          runs,
        );
      });
    }

    test("no tool does anything for a reply the reader has stopped", async () => {
      for (const tool of toolsIn(kind))
        await fc.assert(
          fc.asyncProperty(argumentsFor(tool), async (call) => {
            const world = createToolWorld(kind);
            const args = withTokens(call, await tokensOf(world)) as Record<string, unknown>;
            const before = world.snapshot();
            await callTool(world, tool.name, args, AbortSignal.abort());
            expect({ tool: tool.name, cards: world.cards, changed: world.snapshot() !== before }).toEqual({
              tool: tool.name,
              cards: [],
              changed: false,
            });
          }),
          { ...runs, numRuns: Math.ceil(numRuns / 4) },
        );
    });

    test("every tool has something it can do here", async () => {
      // A tool no call gets through to would pass every rule above for having done nothing.
      const idle: string[] = [];
      for (const tool of toolsIn(kind)) {
        let worked = false;
        for (const call of fc.sample(argumentsFor(tool), { numRuns: 200, seed: 1 })) {
          const world = createToolWorld(kind);
          const args = withTokens(call, await tokensOf(world)) as Record<string, unknown>;
          worked = (await callTool(world, tool.name, args)).error === undefined;
          if (worked) break;
        }
        if (!worked) idle.push(tool.name);
      }
      expect(idle).toEqual([]);
    });
  });

/** What a card shows; its ids are between the app and the tool. */
function wordsOf(card: ToolWorld["cards"][number]): string {
  return JSON.stringify(card, (key, value: unknown) => (key === "id" || key === "threadKey" ? undefined : value));
}

/** Revisions of the same state differ between two worlds: each world counts its own changes. */
const REVISION = /\b[a-z]+\d:[0-9a-f]{64}/gu;
/** Each way a model names the book it is in; the last says nothing at all. */
const THIS_BOOK = ["current", "this", "本书", "当前", ""];

test("in a book's conversation, this book is the same book by any of its names, and when left out", async () => {
  // A place whole is a place of one book, and every tool hands it back as it got it.
  const isPlace = (value: object) => "contentVersion" in value && "cfi" in value;
  const rename = (value: unknown, as: string): unknown => {
    if (Array.isArray(value)) return value.map((item) => rename(item, as));
    if (!value || typeof value !== "object" || isPlace(value)) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        if (key === "bookId" && item === NOVEL) return [key, as];
        // In a list, a blank is no book at all.
        if (key === "bookIds" && Array.isArray(item))
          return [key, item.map((id) => (id === NOVEL ? as || "current" : id))];
        return [key, rename(item, as)];
      }),
    );
  };
  const says = (call: unknown) => JSON.stringify(rename(call, "?")) !== JSON.stringify(call);
  setSystemTime(new Date("2026-09-10T08:00:00Z"));
  try {
    for (const tool of toolsIn("book")) {
      if (!fc.sample(argumentsFor(tool), { numRuns: 100, seed: 1 }).some(says)) continue;
      const naming = argumentsFor(tool).filter(says);
      await fc.assert(
        fc.asyncProperty(naming, fc.constantFrom(...THIS_BOOK), async (call, name) => {
          const outcomes = [];
          for (const args of [call, rename(call, name) as Record<string, unknown>]) {
            const world = createToolWorld("book");
            const { text, error } = await callTool(
              world,
              tool.name,
              withTokens(args, await tokensOf(world)) as Record<string, unknown>,
            );
            // Left out where the tool has to have it, or where that means every book.
            if (
              name === "" &&
              (/bookId: (missing|expected)/u.test(error?.message ?? "") ||
                JSON.stringify(call).includes('"allBooks":true'))
            )
              return;
            outcomes.push({
              tool: tool.name,
              text: text?.replace(REVISION, ""),
              error: error?.message,
              now: world.snapshot(),
            });
          }
          expect(outcomes[1]).toEqual(outcomes[0]!);
        }),
        { ...runs, numRuns: Math.ceil(numRuns / 4) },
      );
    }
  } finally {
    setSystemTime();
  }
});
