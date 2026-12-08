import { describe, expect, test } from "bun:test";
import { hasMeaning, parseStreamedEntry } from "../src/entry-stream";

const REPLY = [
  "GIST: too great or extreme to be expressed in words",
  "HEADWORD: ineffable",
  "PRONUNCIATION: /ɪnˈɛfəbl/",
  "CONTEXT: here, the joy the narrator cannot describe",
  "SENSE: adjective | too great or extreme to be expressed or described in words",
  "EXAMPLE: the ineffable beauty of the dawn",
  "EXAMPLE: an ineffable sadness",
  "SENSE: adjective | not to be uttered; taboo",
  "EXAMPLE: the ineffable name of God",
  "ETYMOLOGY: from Latin *ineffabilis*, 'unutterable'",
  "",
].join("\n");

const FULL = {
  headword: "ineffable",
  gist: "too great or extreme to be expressed in words",
  pronunciation: "/ɪnˈɛfəbl/",
  senses: [
    {
      partOfSpeech: "adjective",
      definition: "too great or extreme to be expressed or described in words",
      examples: ["the ineffable beauty of the dawn", "an ineffable sadness"],
    },
    { partOfSpeech: "adjective", definition: "not to be uttered; taboo", examples: ["the ineffable name of God"] },
  ],
  etymology: "from Latin *ineffabilis*, 'unutterable'",
};

describe("streamed entry parsing", () => {
  test("reads the whole format, leaving out a CONTEXT line the gist already covers", () => {
    expect(parseStreamedEntry(REPLY, "Ineffable")).toEqual(FULL);
    expect(parseStreamedEntry("GIST: g\nCONTEXT: here\n  and more\nSENSE: noun | n\n", "x")).toEqual({
      headword: "x",
      gist: "g",
      senses: [{ partOfSpeech: "noun", definition: "n", examples: [] }],
    });
  });

  test("every prefix parses to a sensible partial entry and never shows a half-written tag", () => {
    let sawGistFirst = false;
    for (let end = 0; end <= REPLY.length; end++) {
      const entry = parseStreamedEntry(REPLY.slice(0, end), "ineffable");
      // Nothing outside the gist appears before the gist line has its colon.
      if (end < "GIST:".length) expect(entry).toEqual({ headword: "ineffable", senses: [] });
      if (entry.gist && !entry.senses.length) sawGistFirst = true;
      expect(entry.gist ?? "").not.toMatch(/HEAD|SENSE|PRON/i);
      for (const sense of entry.senses) {
        expect(sense.definition).not.toBe("");
        expect(sense.partOfSpeech).not.toMatch(/\|/);
      }
      expect(FULL.gist.startsWith(entry.gist ?? "")).toBe(true);
    }
    expect(sawGistFirst).toBe(true);
  });

  test("a partial sense waits for its divider instead of showing a part of speech as the definition", () => {
    const entry = parseStreamedEntry("GIST: g\nSENSE: adjec", "x");
    expect(entry.senses).toEqual([]);
    expect(parseStreamedEntry("GIST: g\nSENSE: adjective | too gr", "x").senses).toEqual([
      { partOfSpeech: "adjective", definition: "too gr", examples: [] },
    ]);
  });

  test("forgives Markdown, fullwidth colons, fences, CRLF and wrapped fields", () => {
    const drifted = [
      "```",
      "**GIST:** 难以言喻的",
      "- **HEADWORD**: ineffable",
      "pronunciation：/ɪnˈɛfəbl/",
      "SENSE：形容词｜无法用言语表达的",
      "  that goes on here",
      "1. EXAMPLE: 难以言喻的美",
      "```",
    ].join("\r\n");
    expect(parseStreamedEntry(drifted, "ineffable")).toEqual({
      headword: "ineffable",
      gist: "难以言喻的",
      pronunciation: "/ɪnˈɛfəbl/",
      senses: [
        { partOfSpeech: "形容词", definition: "无法用言语表达的 that goes on here", examples: ["难以言喻的美"] },
      ],
    });
  });

  test("numbered tags are still tags", () => {
    expect(parseStreamedEntry("GIST: g\nSENSE 1: noun | first\nEXAMPLE 1: e\nSENSE 2: verb | second\n", "x")).toEqual({
      headword: "x",
      gist: "g",
      senses: [
        { partOfSpeech: "noun", definition: "first", examples: ["e"] },
        { partOfSpeech: "verb", definition: "second", examples: [] },
      ],
    });
  });

  test("a sense without a divider is a definition once its line is complete", () => {
    expect(parseStreamedEntry("SENSE: a quick definition\n", "x").senses).toEqual([
      { partOfSpeech: "", definition: "a quick definition", examples: [] },
    ]);
  });

  test("an example before any sense, and a reply in another shape, yield nothing to read", () => {
    expect(hasMeaning(parseStreamedEntry("EXAMPLE: stray\n", "x"))).toBe(false);
    const json = parseStreamedEntry('{"headword":"x","senses":[{"definition":"y"}]}', "x");
    expect(hasMeaning(json)).toBe(false);
    expect(hasMeaning(parseStreamedEntry("HEADWORD: run\n", "ran"))).toBe(false);
    expect(hasMeaning(parseStreamedEntry("GIST: m", "x"))).toBe(true);
  });
});
