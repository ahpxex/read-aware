import { expect, test } from "bun:test";
import type { Book } from "../foliate-js/src/book";
import { CONTENT_QUERY_MAX_SOURCE_BYTES } from "../foliate-js/src/content-budget";
import { locateContentQuotes, readContentRange } from "../foliate-js/src/content-range";
import { withDom } from "./helpers/foliate-dom";

const options = { offset: 0, limit: 100_000, contextChars: 0 };
const allow = () => {};
const documentSection = (id: string, html: string) => ({
  id,
  size: html.length,
  load: () => "",
  createDocument: () => {
    const doc = document.implementation.createHTMLDocument("");
    doc.body.innerHTML = html;
    return doc;
  },
});

test("quotes are found across inline markup and line breaks, and read back as the book's own text", () =>
  withDom(async () => {
    const book: Book = {
      sections: [
        documentSection("ch1.xhtml", "<p>Fear is the <em>mind</em>-killer.</p><script>Fear is</script>"),
        documentSection(
          "ch2.xhtml",
          "<p>Fear is the little-death that brings total obliteration.</p><p>I will face my\n  fear.</p>",
        ),
      ],
    };
    const { results, skippedSections } = await locateContentQuotes(
      book,
      ["Fear is the mind-killer.", "I will face my fear.", "Fear is", "not in this book", " \n "],
      { maxMatches: 16 },
    );
    expect(skippedSections).toBe(0);
    const [killer, face, fear, missing, blank] = results;
    expect(killer.matches).toHaveLength(1);
    expect(killer.matches[0]).toMatchObject({ sectionIndex: 0, text: "Fear is the mind-killer." });
    // The device folded the line break; the book's text keeps it.
    expect(face.matches[0]).toMatchObject({ sectionIndex: 1, text: "I will face my\n  fear." });
    // Script text is not book text: two occurrences, in order.
    expect(fear.matches.map((match) => [match.sectionIndex, match.offset])).toEqual([
      [0, 0],
      [1, 0],
    ]);
    expect(missing).toEqual({ matches: [], incomplete: false });
    expect(blank).toEqual({ matches: [], incomplete: false });
    for (const match of [killer.matches[0], face.matches[0]]) {
      const page = await readContentRange(book, { cfi: match.cfi }, options, allow);
      expect(page.text).toBe(match.text);
      expect(page.cfi).toBe(match.cfi);
    }
  }));

test("occurrences past the cap make a result incomplete; an oversized section is skipped and counted", () =>
  withDom(async () => {
    const book: Book = {
      sections: [
        documentSection("a", "<p>ab ab ab ab</p>"),
        { ...documentSection("b", "<p>ab</p>"), size: CONTENT_QUERY_MAX_SOURCE_BYTES + 1 },
      ],
    };
    const { results, skippedSections } = await locateContentQuotes(book, ["ab"], { maxMatches: 3 });
    expect(results[0].matches).toHaveLength(3);
    expect(results[0].incomplete).toBe(true);
    expect(skippedSections).toBe(1);
  }));

test("text sections (PDF pages) address a passage by quote, and refuse one they cannot single out", async () => {
  const page = "Someone must have slandered Josef K. ".repeat(1) + "x".repeat(200) + " twice twice";
  const repeated = "same same";
  const book: Book = {
    sections: [
      { id: "p1", size: page.length, load: () => "", getText: async () => page },
      { id: "p2", size: repeated.length, load: () => "", getText: async () => repeated },
    ],
  };
  const { results } = await locateContentQuotes(book, ["slandered  Josef K.", "same"], { maxMatches: 16 });
  const [quote] = results[0].matches;
  expect(quote).toMatchObject({ sectionIndex: 0, cfi: "epubcfi(/6/2)", text: "slandered Josef K." });
  expect((await readContentRange(book, { cfi: quote.cfi, textQuote: quote.textQuote }, options, allow)).text).toBe(
    "slandered Josef K.",
  );
  // "same same": each occurrence has the other as its context, so both are addressable.
  expect(results[1].matches).toHaveLength(2);
  expect(results[1].incomplete).toBe(false);
});
