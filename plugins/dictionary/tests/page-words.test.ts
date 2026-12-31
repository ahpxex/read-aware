import { describe, expect, test } from "bun:test";
import type { PluginDocument, PluginPageContent } from "@read-aware/plugin-types";
import { registerPageWords, shortened, wordsIn } from "../src/page-words";
import type { DictionaryPluginContext, SavedWord } from "../src/types";

const word = (term: string, gist: string, headword = term): PluginDocument<SavedWord> => ({
  id: `Simplified Chinese ${term.toLowerCase()}`,
  updatedAt: "2026-12-31T00:00:00.000Z",
  revision: "a".repeat(32),
  data: {
    term,
    language: "Simplified Chinese",
    entry: { headword, gist, senses: [] },
    addedAt: "2026-12-31T00:00:00.000Z",
  },
});

function fixture(words: PluginDocument<SavedWord>[], reply: (prompt: string) => string) {
  const glosses = new Map<string, unknown>();
  const prompts: string[] = [];
  const revisions: number[] = [];
  let content!: PluginPageContent;
  let changed!: (change: { status: string }) => void;
  const ctx = {
    locale: "zh-Hans",
    services: {
      storage: {
        collection: (name: string) =>
          name === "words"
            ? { list: async () => words }
            : {
                get: async (id: string) => (glosses.has(id) ? { data: glosses.get(id) } : null),
                put: async (id: string, data: unknown) => void glosses.set(id, data),
              },
        observeDocuments: (_query: unknown, handler: typeof changed) => {
          changed = handler;
          return { dispose() {} };
        },
      },
      llm: {
        askDetailed: async ({ prompt }: { prompt: string }) => {
          prompts.push(prompt);
          return { value: reply(prompt), attempts: [{ stopReason: "stop" }] };
        },
      },
    },
    contributions: {
      pageContents: {
        register: (registered: PluginPageContent) => {
          content = registered;
          return {
            dispose() {},
            updateState: async ({ revision }: { revision: number }) => {
              revisions.push(revision);
              return { status: "applied" };
            },
          };
        },
      },
    },
  } as unknown as DictionaryPluginContext;
  registerPageWords(ctx);
  const ask = (text: string) =>
    content.provide({ book: { id: "book", title: "Book" }, passages: [{ id: "p0", text, kind: "paragraph" }] });
  return { ask, prompts, revisions, words, changed: () => changed({ status: "ready" }) };
}

describe("saved words on the page", () => {
  test("stand where the paragraph first has them, whole, the longer of two within one another", () => {
    const words = [word("hole", "洞"), word("Black Hole", "黑洞"), word("art", "艺术")];
    const text = "The part where a black hole meets another hole.";
    expect(wordsIn(text, words).map(({ start, end }) => text.slice(start, end))).toEqual(["black hole"]);
  });

  test("have their short meanings written once, together", async () => {
    const { ask, prompts } = fixture(
      [word("wan", "形容脸色苍白、没有血色"), word("relief", "指衬托")],
      () => "[1] 苍白\n[2] 衬托。",
    );
    const text = "A wan face in relief.";
    expect(await ask(text)).toEqual({
      p0: {
        kind: "words",
        language: "zh-Hans",
        words: [
          { start: 2, end: 5, text: "苍白" },
          { start: 14, end: 20, text: "衬托" },
        ],
      },
    });
    await ask(text);
    expect(prompts).toHaveLength(1);
    expect(await ask("Nothing saved is here.")).toEqual({});
  });

  test("fall back to the beginning of the definition while the model cannot be reached", async () => {
    const { ask } = fixture([word("wan", "苍白的，没有血色的样子")], () => {
      throw Object.assign(new Error("offline"), { code: "ai/network" });
    });
    expect((await ask("A wan face.")).p0).toMatchObject({ words: [{ text: "苍白的" }] });
    expect(shortened("(adj.) pale; lacking colour")).toBe("pale");
  });

  test("follow the list: a word saved while reading appears on the page", async () => {
    const fixtureOf = fixture([], () => "[1] 苍白");
    fixtureOf.changed();
    expect(fixtureOf.revisions).toEqual([]);
    expect(await fixtureOf.ask("A wan face.")).toEqual({});
    fixtureOf.words.push(word("wan", "苍白"));
    fixtureOf.changed();
    expect(fixtureOf.revisions).toEqual([1]);
    expect(Object.keys(await fixtureOf.ask("A wan face."))).toEqual(["p0"]);
  });
});
