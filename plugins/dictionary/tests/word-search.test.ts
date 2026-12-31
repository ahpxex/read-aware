import { expect, test } from "bun:test";
import type { PluginSearchSource } from "@read-aware/plugin-types";
import type { DictionaryPluginContext, SavedWord } from "../src/types";
import { registerWordSearch } from "../src/word-search";

const word = (term: string, definition: string) => ({
  id: `English ${term}`,
  revision: term,
  updatedAt: "2027-01-01T00:00:00.000Z",
  data: {
    term,
    language: "English",
    entry: { headword: term, senses: [{ partOfSpeech: "", definition, examples: [] }] },
    addedAt: "2027-01-01T00:00:00.000Z",
  } satisfies SavedWord,
});

function source(saved: ReturnType<typeof word>[]): PluginSearchSource {
  let registered!: PluginSearchSource;
  registerWordSearch({
    locale: "en",
    contributions: { searchSources: { register: (value: PluginSearchSource) => (registered = value) } },
    services: {
      storage: {
        collection: () => ({ list: async () => saved, get: async (id: string) => saved.find((doc) => doc.id === id) }),
      },
    },
  } as unknown as DictionaryPluginContext);
  return registered;
}

test("words that begin with what was typed come before those that hold it, and those before a meaning that does", async () => {
  const words = source([
    word("odour", "What a smell is called"),
    word("antismell", "None at all"),
    word("Smell", "To perceive by the nose"),
    word("dilemma", "A hard choice"),
  ]);
  const found = await words.search({ query: " smell ", limit: 10 });
  expect(found.map((result) => result.title)).toEqual(["Smell", "antismell", "odour"]);
  expect(found[0]).toEqual({ id: "English Smell", title: "Smell", detail: "To perceive by the nose" });
  expect(await words.search({ query: "smell", limit: 1 })).toHaveLength(1);
  expect(await words.search({ query: "nowhere", limit: 10 })).toEqual([]);
});

test("a word found opens its entry, and one deleted since says so", async () => {
  const words = source([word("dilemma", "A hard choice")]);
  expect(await words.open({ id: "English dilemma" })).toMatchObject({ view: { kind: "detail" } });
  expect(await words.open({ id: "English gone" })).toEqual({ toast: "This word is no longer saved" });
});
