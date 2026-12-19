import { describe, expect, test } from "bun:test";
import type { PluginDictionaryEntry, PluginDocument } from "@read-aware/plugin-types";
import { savedWordsCsv } from "../src/export";
import { definitionOf, idFor, passageOf } from "../src/format";
import type { DictionaryContext, SavedWord } from "../src/types";
import { wordDetailView } from "../src/views";

const entry: PluginDictionaryEntry = {
  headword: "serendipity",
  pronunciation: "/ˌserənˈdipədē/",
  senses: [
    {
      partOfSpeech: "noun",
      definition: 'a happy, "unexpected" discovery',
      examples: ["It was pure serendipity."],
    },
  ],
  etymology: "Coined by Horace Walpole.",
  contextualMeaning: "A fortunate accident.",
};

describe("dictionary formatting", () => {
  test("uses a stable case-insensitive document identity", () => {
    expect(idFor("  Serendipity ", "English")).toBe("English serendipity");
  });

  test("summarizes the first dictionary sense", () => {
    expect(definitionOf(entry)).toBe('(noun) a happy, "unexpected" discovery');
  });

  test("summarizes an entry with a gist by its gist", () => {
    expect(definitionOf({ ...entry, gist: "a lucky find" })).toBe("a lucky find");
  });

  test("a saved word's passage is the sentence it came from, never the word echoed back", () => {
    expect(passageOf("Serendipity", "  serendipity ")).toBeUndefined();
    expect(passageOf("serendipity", undefined)).toBeUndefined();
    expect(passageOf("serendipity", "  It was pure serendipity. ")).toBe("It was pure serendipity.");
  });

  test("a word saved before the guard, with itself as its passage, shows no passage quote", () => {
    const ctx = { locale: "en", services: { storage: { get: () => undefined } } } as unknown as DictionaryContext;
    const doc = (context: string): PluginDocument<SavedWord> => ({
      id: "English serendipity",
      updatedAt: "2026-07-24T00:00:00.000Z",
      revision: "a".repeat(32),
      data: {
        term: "serendipity",
        language: "English",
        targetLanguage: "en",
        entry,
        context,
        addedAt: "2026-07-24T00:00:00.000Z",
      },
    });
    const quotes = (context: string) =>
      wordDetailView(ctx, doc(context)).content.filter((block) => block.kind === "quote");
    expect(quotes("Serendipity")).toEqual([]);
    expect(quotes("It was pure serendipity.")).toEqual([
      { kind: "quote", text: "It was pure serendipity.", caption: undefined },
    ]);
  });

  test("exports a UTF-8 Excel-friendly CSV with escaped cells", () => {
    const saved: PluginDocument<SavedWord>[] = [
      {
        id: "English serendipity",
        updatedAt: "2026-07-24T00:00:00.000Z",
        revision: "a".repeat(32),
        data: {
          term: "serendipity",
          language: "English",
          targetLanguage: "en",
          entry,
          bookTitle: "Frankenstein",
          context: "A happy, unexpected discovery.",
          addedAt: "2026-07-24T00:00:00.000Z",
        },
      },
    ];

    const csv = savedWordsCsv(saved, "en");
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"noun: a happy, ""unexpected"" discovery');
    expect(csv).toContain('"Frankenstein"');
    expect(csv.split("\r\n")).toHaveLength(2);
  });
});
