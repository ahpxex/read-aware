import { describe, expect, spyOn, test } from "bun:test";
import {
  foldSearchIndex,
  foldSearchQuery,
  search,
  searchAsync,
  searchMatcher,
  type SearchOptions,
  type SearchResult,
} from "../foliate-js/src/search";
import { indexText } from "../foliate-js/src/text-index";
import { collectTextAsync, textWalker } from "../foliate-js/src/text-walker";
import { withDom } from "./helpers/foliate-dom";

async function collectSearch(strings: string[], query: string, options: SearchOptions = {}, signal?: AbortSignal) {
  const results: SearchResult[] = [];
  for await (const result of searchAsync(strings, query, options, signal)) results.push(result);
  return results;
}

// Expire the scheduling quantum deterministically; timers still run on the real event loop.
async function withExpiredQuantum(run: () => Promise<void>) {
  let time = 0;
  const clock = spyOn(performance, "now").mockImplementation(() => (time += 9));
  try {
    await run();
  } finally {
    clock.mockRestore();
  }
}

describe("text offset index", () => {
  test("keeps boundaries on real nodes, including empty chunks", () => {
    const index = indexText(["", "ab", "", "cd", ""]);
    expect(index.range(0, 2)).toEqual({ startIndex: 1, startOffset: 0, endIndex: 1, endOffset: 2 });
    expect(index.range(2, 4)).toEqual({ startIndex: 3, startOffset: 0, endIndex: 3, endOffset: 2 });
    expect(index.range(1, 3)).toEqual({ startIndex: 1, startOffset: 1, endIndex: 3, endOffset: 1 });
    expect(index.range(2, 2)).toEqual({ startIndex: 3, startOffset: 0, endIndex: 3, endOffset: 0 });
  });
  test("rejects invalid ranges", () => {
    expect(() => indexText([]).range(0, 0)).toThrow(RangeError);
    const index = indexText(["abc"]);
    for (const [start, end] of [
      [-1, 1],
      [2, 1],
      [0, 4],
      [0, NaN],
      [0.5, 1],
    ]) {
      expect(() => index.range(start, end)).toThrow(RangeError);
    }
  });
});

describe("engine search", () => {
  test.each(["variant", "accent", "base", "case"] as const)(
    "finds matches at the end of content (%s)",
    (sensitivity) => {
      const results = [...search(["abc"], "bc", { sensitivity })];
      expect(results).toHaveLength(1);
      expect(results[0].excerpt.match).toBe("bc");
      expect(results[0].range.endOffset).toBe(3);
    },
  );
  test("preserves intermediate nodes in excerpts", () => {
    const results = [...search(["left A", "BCD", "E right"], "ABCDE", { sensitivity: "variant" })];
    expect(results[0].excerpt).toEqual({ pre: "left ", match: "ABCDE", post: " right" });
  });
  test("does not mistake identical endpoint strings for the same node", () => {
    expect([...search(["x", "y", "x"], "xyx")][0].excerpt.match).toBe("xyx");
  });
  test("overlapping matches may start before the preceding match ends", () => {
    const results = [...search(["a", "a", "a", "a"], "aa", { sensitivity: "variant" })];
    expect(results.map((result) => result.range.startIndex)).toEqual([0, 1, 2]);
    expect(results.every((result) => result.excerpt.match === "aa")).toBe(true);
  });
  test("whole words may cross inline element boundaries", () => {
    expect([...search(["hello wo", "rld"], "world", { granularity: "word" })][0].excerpt.match).toBe("world");
    expect([...search(["worldwide"], "world", { granularity: "word" })]).toEqual([]);
  });
  test("whitespace normalization preserves the exact source range", () => {
    const results = [...search(["a \n", "\t b"], "a b")];
    expect(results).toHaveLength(1);
    expect(results[0].excerpt.match).toBe("a \n\t b");
  });
  test("empty queries and content terminate without matches", () => {
    for (const options of [{ sensitivity: "variant" }, { sensitivity: "base" }] satisfies SearchOptions[]) {
      expect([...search([], "a", options)]).toEqual([]);
      expect([...search([""], "a", options)]).toEqual([]);
      expect([...search(["abc"], "", options)]).toEqual([]);
    }
    expect([...search(["abc"], "\u200e")]).toEqual([]);
  });
  test("case, diacritics, Unicode and locale controls remain independent", () => {
    expect([...search(["Café"], "cafe", { sensitivity: "base" })]).toHaveLength(1);
    expect([...search(["Café"], "cafe", { sensitivity: "accent" })]).toHaveLength(0);
    expect([...search(["Café"], "café", { sensitivity: "accent" })]).toHaveLength(1);
    expect([...search(["Café"], "café", { sensitivity: "variant" })]).toHaveLength(0);
    expect([...search(["İx"], "x", { sensitivity: "accent", locales: "en" })][0].range.startOffset).toBe(1);
    expect([...search(["a", "😀", "b"], "😀")][0].range).toEqual({
      startIndex: 1,
      startOffset: 0,
      endIndex: 1,
      endOffset: 2,
    });
    expect([...search(["中文", "阅读"], "阅读", { locales: "zh" })][0].excerpt.match).toBe("阅读");
  });
});

describe("folded search", () => {
  test("matches only whole graphemes and whole source code points", () => {
    // A single member of a ZWJ family is not the family; the joiner is a format character.
    expect([...search(["👨\u200d👩\u200d👧"], "👨")]).toEqual([]);
    expect([...search(["👨\u200d👩\u200d👧"], "👨\u200d👩\u200d👧")]).toHaveLength(1);
    // Accents matter: the base letter alone does not match a precomposed or decomposed accented letter.
    expect([...search(["é e\u0301"], "e", { sensitivity: "accent" })]).toEqual([]);
    expect([...search(["é e\u0301"], "é", { sensitivity: "accent" })].map((r) => r.excerpt.match)).toEqual([
      "é",
      "e\u0301",
    ]);
    // Accents folded: both forms match and the range covers the mark.
    expect([...search(["é e\u0301"], "e", { sensitivity: "base" })].map((r) => r.excerpt.match)).toEqual([
      "é",
      "e\u0301",
    ]);
  });
  test("compatibility forms fold to their plain letters unless the search is exact", () => {
    expect([...search(["Ｃａｆé ﬁne"], "cafe fine", { sensitivity: "base" })]).toHaveLength(1);
    expect([...search(["Ｃａｆé"], "CAFÉ", { sensitivity: "accent" })]).toHaveLength(1);
    expect([...search(["Ｃａｆé"], "Café", { sensitivity: "variant" })]).toEqual([]);
    // The dot above İ is an accent: it survives accent-sensitive folding and falls with base folding.
    expect([...search(["İstanbul"], "istanbul", { sensitivity: "accent", locales: "en" })]).toEqual([]);
    expect(
      [...search(["İstanbul"], "istanbul", { sensitivity: "base", locales: "en" })].map((r) => r.excerpt.match),
    ).toEqual(["İstanbul"]);
  });
  test("whole words respect boundaries after folding and across nodes", () => {
    expect(
      [...search(["Hello WOR", "LD, hello"], "world", { granularity: "word" })].map((r) => r.excerpt.match),
    ).toEqual(["WORLD"]);
    expect([...search(["Worldwide"], "world", { granularity: "word", sensitivity: "base" })]).toEqual([]);
    expect([...search(["a b  c"], "b c", { granularity: "word" })].map((r) => r.excerpt.match)).toEqual(["b  c"]);
  });
  test("a book-length section folds and scans in linear time", () => {
    const filler = "The quick brown fox jumps over the lazy dog while thinking about inheritance. ";
    const text = filler.repeat(4000) + "It is often hard to see the misuse until it is in the rear-view mirror.";
    const started = performance.now();
    const results = [...search([text], "rear-view mirror", { sensitivity: "accent" })];
    const elapsed = performance.now() - started;
    expect(results).toHaveLength(1);
    expect(results[0].range.endOffset).toBe(text.length - 1);
    // The collator window took minutes on 300 KB; folding must stay well under a second.
    expect(elapsed).toBeLessThan(1500);
  });
});

describe("document text walking", () => {
  test("search returns DOM ranges and ignores script/style content", () =>
    withDom((window) => {
      const doc = window.document;
      doc.body.innerHTML = "<script>world</script><style>.world{color:red}</style><p>hello wo<em>rld</em></p>";
      const results = [...searchMatcher(textWalker, { matchWholeWords: true })(doc, "world")];
      expect(results).toHaveLength(1);
      expect(results[0].range.toString()).toBe("world");
      expect(results[0].range.startContainer.ownerDocument).toBe(doc);
    }));
  test("a text-node selection is clipped and maps back to original offsets", () =>
    withDom((window) => {
      const doc = window.document;
      doc.body.textContent = "Hello world!";
      const node = doc.body.firstChild!;
      const range = doc.createRange();
      range.setStart(node, 6);
      range.setEnd(node, 11);
      const results = [
        ...textWalker(range, function* (strings, makeRange) {
          expect(strings).toEqual(["world"]);
          yield makeRange(0, 1, 0, 4);
        }),
      ];
      expect(results[0].toString()).toBe("orl");
      expect(results[0].startOffset).toBe(7);
    }));
  test("multi-node selections clip both edges", () =>
    withDom((window) => {
      const doc = window.document;
      doc.body.innerHTML = "<p>before world <em>and after</em></p>";
      const range = doc.createRange();
      range.setStart(doc.querySelector("p")!.firstChild!, 7);
      range.setEnd(doc.querySelector("em")!.firstChild!, 3);
      expect([
        ...textWalker(range, function* (strings, makeRange) {
          expect(strings).toEqual(["world ", "and"]);
          yield makeRange(0, 0, 1, 3).toString();
        }),
      ]).toEqual(["world and"]);
    }));
});

describe("cooperative content search", () => {
  test("async and sync share Unicode, word, whitespace, overlap and cross-node semantics", async () => {
    for (const sensitivity of ["variant", "accent", "base", "case"] as const) {
      for (const granularity of ["word", "grapheme"] as const) {
        for (const [strings, query] of [
          [["left A", "BCD", "E right"], "ABCDE"],
          [["aaaa"], "aa"],
          [["Café cafe CAFÉ"], "café"],
          [["İx"], "x"],
          [["a", "😀", "b"], "😀"],
          [["中文", "阅读"], "阅读"],
          [["a \n", "\t b"], "a b"],
          [["a\u200eb"], "ab"],
          [["worldwide world"], "world"],
          [["abc"], "\u200e"],
          [[""], "x"],
        ] satisfies Array<[string[], string]>) {
          const options = { sensitivity, granularity };
          expect(await collectSearch(strings, query, options)).toEqual([...search(strings, query, options)]);
        }
      }
    }
  });

  test("bounded substring scans preserve overlapping starts at both sides of a chunk edge", async () => {
    const strings = ["x".repeat(32767) + "aaa", "x".repeat(32767) + "aa"];
    const options = { sensitivity: "variant" } as const;
    const results = await collectSearch(strings, "aa", options);
    expect(results).toEqual([...search(strings, "aa", options)]);
    expect(results.map((result) => [result.range.startIndex, result.range.startOffset])).toEqual([
      [0, 32767],
      [0, 32768],
      [1, 32767],
    ]);
  });

  test("no-hit, whitespace-only and format-only scans accept timer cancellation before completion", () =>
    withExpiredQuantum(async () => {
      for (const text of ["x".repeat(4096), " ".repeat(4096), "\u200e".repeat(4096)]) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 0);
        try {
          await expect(collectSearch([text], "missing", {}, controller.signal)).rejects.toMatchObject({
            name: "AbortError",
          });
        } finally {
          clearTimeout(timer);
        }
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 0);
      try {
        await expect(
          collectSearch(["x".repeat(100000)], "missing", { sensitivity: "variant" }, controller.signal),
        ).rejects.toMatchObject({ name: "AbortError" });
      } finally {
        clearTimeout(timer);
      }
      expect(await collectSearch(["sibling"], "sibling")).toHaveLength(1);
    }));

  test("pre-cancellation reads no content and cancellation after a hit stops the iterator", async () => {
    const strings = new Proxy(["aa"], {
      get() {
        throw new Error("must not read");
      },
    });
    await expect(collectSearch(strings, "a", {}, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    const controller = new AbortController();
    const iterator = searchAsync(["aaaa"], "aa", {}, controller.signal);
    expect((await iterator.next()).value).toMatchObject({ excerpt: { match: "aa" } });
    controller.abort();
    await expect(iterator.next()).rejects.toMatchObject({ name: "AbortError" });
    expect((await iterator.next()).done).toBe(true);
  });

  test("asynchronous DOM collection shares range clipping and script/style filtering", () =>
    withDom(async ({ document: doc }) => {
      doc.body.innerHTML =
        "<script>hidden</script><style>.hidden { color: red }</style><p>before world <em>and after</em></p>";
      const whole = await collectTextAsync(doc);
      expect(whole.strings).toEqual(["before world ", "and after"]);
      const range = doc.createRange();
      range.setStart(doc.querySelector("p")!.firstChild!, 7);
      range.setEnd(doc.querySelector("em")!.firstChild!, 3);
      const clipped = await collectTextAsync(range);
      expect(clipped.strings).toEqual(["world ", "and"]);
      expect(clipped.makeRange(0, 1, 1, 3).toString()).toBe("orld and");
      range.setEnd(range.startContainer, 12);
      const single = await collectTextAsync(range);
      expect(single.strings).toEqual(["world"]);
      expect(single.makeRange(0, 1, 0, 4).startOffset).toBe(8);
    }));

  test("DOM collection yields during traversal and stops before visiting the remaining nodes", () =>
    withDom(async ({ document: doc }) => {
      for (let index = 0; index < 2048; index++) doc.body.append(doc.createTextNode("x"));
      await withExpiredQuantum(async () => {
        let visited = 0;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 0);
        try {
          await expect(
            collectTextAsync(
              doc,
              () => {
                visited++;
                return NodeFilter.FILTER_ACCEPT;
              },
              controller.signal,
            ),
          ).rejects.toMatchObject({ name: "AbortError" });
          expect(visited).toBe(256);
        } finally {
          clearTimeout(timer);
        }
      });
    }));
});

describe("stored search index", () => {
  test("folds as the search folds: case and width folded, accents kept, whitespace collapsed", async () => {
    const folded = await foldSearchIndex(["Ａbc  Ünd\u00a0\t", "ﬁne\u200bX 资本"], "en");
    expect(folded).toEqual({ text: "abc u\u0308nd fineX 资本".replace("X", "x"), locale: "en" });
    // A format character is transparent but ends a whitespace run, as in the search.
    expect((await foldSearchIndex([" \u200b x"], "en")).text).toBe("  x");
    // The locale the search folds in, kept with the index; an invalid tag
    // falls back to English. ASCII letters fold alike in every locale, as in
    // the search; others fold by the locale.
    expect(await foldSearchIndex(["Iİ"], "tr")).toEqual({ text: "i" + "İ".toLocaleLowerCase("tr"), locale: "tr" });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await foldSearchIndex(["I"], "en_US")).toEqual({ text: "i", locale: "en" });
    } finally {
      warn.mockRestore();
    }
    expect(foldSearchQuery("ISTANBUL Ǆ", "en")).toBe("istanbul ǆ".normalize("NFKD"));
  });

  test("holds a query composed unlike the text, in locales that lower-case marks by context", async () => {
    const pairs = [
      ["İ", "I\u0307"],
      ["Í x", "I\u0301"],
      ["xİy", "I\u0307"],
      ["I\u0307stanbul", "İSTANBUL"],
      ["ǅ é", "D\u017e E\u0301"],
    ];
    const prefiltered: SearchOptions[] = [
      { granularity: "grapheme", sensitivity: "accent" },
      { granularity: "word", sensitivity: "accent" },
      { granularity: "grapheme", sensitivity: "variant" },
    ];
    for (const locales of ["en", "tr", "lt"])
      for (const [text, query] of pairs) {
        const index = await foldSearchIndex([text!], locales);
        const holds = index.text.includes(foldSearchQuery(query!, index.locale));
        for (const options of prefiltered)
          if (!search([text!], query!, { ...options, locales }).next().done)
            expect({ text, query, locales, options, holds }).toEqual({ text, query, locales, options, holds: true });
      }
    // Matching case and whole words compares decompositions without
    // lower-casing them, so it finds what the index cannot hold: the location
    // search does not prefilter it.
    const index = await foldSearchIndex(["İ"], "tr");
    expect(search(["İ"], "I\u0307", { locales: "tr", granularity: "word", sensitivity: "variant" }).next().done).toBe(
      false,
    );
    expect(index.text.includes(foldSearchQuery("I\u0307", "tr"))).toBe(false);
  });

  test("holds the folded query wherever the search finds it", async () => {
    // Characters whose folds differ by locale, case, width, composition and spacing.
    const alphabet = [
      ...Array.from("aAbBiIıİsSσΣςéÉ"),
      "e\u0301",
      "\u0301",
      "I\u0307",
      "\u0307",
      "i\u0307\u0301",
      ...Array.from("ﬁＡａǅǄß"),
      " ",
      "  ",
      "\u00a0",
      "\t",
      "\u200b",
      "\u00ad",
      ...Array.from("资本论"),
      "😀",
      "𠀀",
      ".",
      "-",
    ];
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    // What an in-book search runs: case folded, or matched (exactly, unless
    // also whole words, which the location search does not prefilter).
    const variants: SearchOptions[] = [
      { granularity: "grapheme", sensitivity: "accent" },
      { granularity: "word", sensitivity: "accent" },
      { granularity: "grapheme", sensitivity: "variant" },
    ];
    let found = 0;
    // An invalid tag falls back to English with a warning, here expected.
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    for (let trial = 0; trial < 400; trial++) {
      const chars = Array.from({ length: 6 + random(30) }, () => alphabet[random(alphabet.length)]!);
      const text = chars.join("");
      const cuts = [0, random(text.length + 1), random(text.length + 1), text.length].sort((a, b) => a - b);
      const strs = cuts.slice(1).map((end, index) => text.slice(cuts[index], end));
      const from = random(chars.length);
      const to = from + 1 + random(Math.min(6, chars.length - from));
      let query = chars.slice(from, to).join("").trim();
      const casing = random(3);
      if (casing === 0) query = query.toUpperCase();
      else if (casing === 1) query = query.toLowerCase();
      // The query composed or decomposed unlike the text.
      const form = random(3);
      if (form === 0) query = query.normalize("NFD");
      else if (form === 1) query = query.normalize("NFC");
      if (!query) continue;
      for (const locales of ["en", "tr", "lt", "el", "en_US"]) {
        const index = await foldSearchIndex(strs, locales);
        const needle = foldSearchQuery(query, index.locale);
        for (const options of variants) {
          if (!search(strs, query, { ...options, locales }).next().done) {
            found++;
            expect({ text, query, locales, options, holds: index.text.includes(needle) }).toEqual({
              text,
              query,
              locales,
              options,
              holds: true,
            });
          }
        }
      }
    }
    warn.mockRestore();
    // The trials exercise matches, not only misses.
    expect(found).toBeGreaterThan(500);
  });
});
