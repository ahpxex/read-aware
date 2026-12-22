import { expect, test } from "bun:test";
import {
  addressAt,
  blocksIn,
  buildChapterLayout,
  MAX_SENTENCE_CHARS,
  offsetOf,
  parseChapterLayout,
  readWindow,
  sentenceCount,
  sentenceEndAt,
  spanAt,
} from "./book-layout";

const text = "第一章 开端 他来了。她走了！谁知道呢？ 第二段只有一句。 Third block. It has two.";
const starts = [0, text.indexOf("他来了"), text.indexOf("第二段"), text.indexOf("Third")];
const layout = buildChapterLayout(text, starts, { headings: [{ offset: 0, level: 2 }] });

test("blocks and sentences are start offsets into the unchanged text", () => {
  expect(layout.paragraphs).toEqual(starts);
  expect(layout.headings).toEqual([{ paragraph: 0, level: 2 }]);
  expect(layout.sentences.map((at) => text.slice(at, at + 3))).toEqual([
    "第一章",
    "他来了",
    "她走了",
    "谁知道",
    "第二段",
    "Thi",
    "It ",
  ]);
  expect([0, 1, 2, 3].map((paragraph) => sentenceCount(layout, paragraph))).toEqual([1, 3, 1, 2]);
  expect(parseChapterLayout(JSON.parse(JSON.stringify(layout)), text.length)).toEqual(layout);
});

test("an offset and its address convert both ways", () => {
  for (const [index, at] of layout.sentences.entries()) {
    const address = addressAt(layout, at);
    expect(offsetOf(layout, text.length, address)).toBe(at);
    // Any character of a sentence resolves to that sentence.
    const end = layout.sentences[index + 1] ?? text.length;
    expect(addressAt(layout, end - 1)).toEqual(address);
    expect(sentenceEndAt(layout, text.length, at)).toBe(end);
  }
  expect(addressAt(layout, text.indexOf("谁知道") + 1)).toEqual({ paragraph: 1, sentence: 2 });
  expect(addressAt(layout, 10_000)).toEqual({ paragraph: 3, sentence: 1 });
  expect(offsetOf(layout, text.length, { paragraph: 1, sentence: 9 })).toBe(starts[2]!);
  expect(offsetOf(layout, text.length, { paragraph: 9, sentence: 0 })).toBe(text.length);
});

test("a range reports the sentences it starts and ends in", () => {
  const start = text.indexOf("她走了");
  expect(spanAt(layout, start, text.indexOf("第二段") + 2)).toEqual({
    start: { paragraph: 1, sentence: 1 },
    end: { paragraph: 2, sentence: 0 },
  });
  expect(spanAt(layout, start, start)).toEqual({
    start: { paragraph: 1, sentence: 1 },
    end: { paragraph: 1, sentence: 1 },
  });
});

test("a bounded read takes whole sentences and says where the rest begins", () => {
  const from = text.indexOf("他来了");
  const first = readWindow(layout, text.length, { from: from + 1, budget: 9 });
  expect(text.slice(first.start, first.end)).toBe("他来了。她走了！");
  expect(first.next).toBe(first.end);
  // One sentence is returned even when it alone exceeds the budget.
  const tight = readWindow(layout, text.length, { from, budget: 1 });
  expect(text.slice(tight.start, tight.end)).toBe("他来了。");
  // A ceiling is honoured on a sentence boundary, and nothing follows it.
  const ceiling = text.indexOf("第二段");
  const fenced = readWindow(layout, text.length, { from, to: ceiling, budget: 10_000 });
  expect(text.slice(fenced.start, fenced.end)).toBe("他来了。她走了！谁知道呢？ ");
  expect(fenced.next).toBeNull();
  expect(readWindow(layout, text.length, { from: ceiling, to: ceiling, budget: 100 })).toEqual({
    start: ceiling,
    end: ceiling,
    next: null,
  });
  const rest = readWindow(layout, text.length, { from: 0, budget: 10_000 });
  expect(rest).toEqual({ start: 0, end: text.length, next: null });
});

test("blocks of a range carry their heading level and the slice inside the range", () => {
  const from = text.indexOf("她走了");
  expect(blocksIn(layout, 0, from).map(({ paragraph, level }) => [paragraph, level])).toEqual([
    [0, 2],
    [1, undefined],
  ]);
  const [block] = blocksIn(layout, from, from + 4);
  expect(text.slice(block!.start, block!.end)).toBe("她走了！");
  expect(blocksIn(layout, 5, 5)).toEqual([]);
});

test("text without sentence punctuation is still cut into bounded units", () => {
  const long = "数".repeat(MAX_SENTENCE_CHARS * 2 + 10) + "😀".repeat(3);
  const cut = buildChapterLayout(long, [0]);
  expect(cut.sentences).toEqual([0, MAX_SENTENCE_CHARS, MAX_SENTENCE_CHARS * 2]);
  const pairs = buildChapterLayout("😀".repeat(MAX_SENTENCE_CHARS), [0]);
  // Never between the halves of a surrogate pair.
  expect(pairs.sentences).toEqual([0, MAX_SENTENCE_CHARS, MAX_SENTENCE_CHARS * 2].slice(0, pairs.sentences.length));
  expect(pairs.sentences.every((at) => at % 2 === 0)).toBe(true);
});

test("block starts are normalised and a mismatched layout is rejected", () => {
  const short = buildChapterLayout("abc def.", [4, 4, 99, -1, 2.5]);
  expect(short.paragraphs).toEqual([0, 4]);
  expect(buildChapterLayout("", [])).toEqual({ unit: "paragraph", paragraphs: [0], sentences: [0] });
  expect(buildChapterLayout("page one", [], { unit: "page" }).unit).toBe("page");
  expect(parseChapterLayout({ ...layout, paragraphs: [0, 999] }, text.length)).toBeNull();
  expect(parseChapterLayout({ ...layout, sentences: [0] }, text.length)).toBeNull();
  expect(parseChapterLayout({ ...layout, headings: [{ paragraph: 9, level: 1 }] }, text.length)).toBeNull();
  expect(parseChapterLayout({ ...layout, unit: "line" }, text.length)).toBeNull();
});

test("a cut lands before a surrogate pair it would split, at both ends of the pair range", () => {
  for (const pair of ["\u{10000}", "😀", "\u{10ffff}"]) {
    // One character in front puts every even offset between two halves.
    const text = "x" + pair.repeat(MAX_SENTENCE_CHARS);
    expect(buildChapterLayout(text, [0]).sentences).toEqual([0, MAX_SENTENCE_CHARS - 1, MAX_SENTENCE_CHARS * 2 - 1]);
  }
  // A half on its own is not a pair: nothing to keep together.
  for (const cut of [
    "\ud83d数",
    "数\ude00",
    "\ud7ff\ude00",
    "\ud83d\udbff",
    "\ud83d\ue000",
    "\udc00\ude00",
    "数\ude00😀",
  ]) {
    const text = "数".repeat(MAX_SENTENCE_CHARS - 1) + cut + "数".repeat(10);
    expect(buildChapterLayout(text, [0]).sentences).toEqual([0, MAX_SENTENCE_CHARS]);
  }
});

test("a block starts at any offset inside the text, in whatever order the starts came", () => {
  expect(buildChapterLayout("abcdef", [5, 1, 3]).paragraphs).toEqual([0, 1, 3, 5]);
  expect(buildChapterLayout("abcdef", [6, 7, -1, 2.5]).paragraphs).toEqual([0]);
});

test("a stored layout is used only when it describes this text", () => {
  // "One. Two." and "Three.": two blocks, three sentences.
  const words = "One. Two.Three.";
  const stored = { unit: "paragraph", paragraphs: [0, 9], sentences: [0, 5, 9] };
  const parse = (patch: object, length = words.length) => parseChapterLayout({ ...stored, ...patch }, length);
  expect(parse({})).toEqual(stored as never);
  expect(parse({ headings: [] })).toEqual(stored as never);
  expect(parse({ unit: "page" })!.unit).toBe("page");
  expect(parseChapterLayout({ unit: "page", paragraphs: [0], sentences: [0] }, 0)).not.toBeNull();
  // The last start may be the last character, never past it.
  expect(parse({ sentences: [0, 5, 9, 14] })).not.toBeNull();
  expect(parse({ sentences: [0, 5, 9, 15] })).toBeNull();
  for (const paragraphs of [
    undefined,
    null,
    {},
    "09",
    [],
    [1, 9],
    [0, 9, 9],
    [0, 9, 5],
    [0, "9"],
    [0, 9.5],
    [0, Number.NaN],
  ])
    expect(parse({ paragraphs }), JSON.stringify(paragraphs)).toBeNull();
  for (const sentences of [undefined, [], [5, 9], [0, 5], [0, 9, 9], [0, 9, 5], [0, null, 9]])
    expect(parse({ sentences }), JSON.stringify(sentences)).toBeNull();
  for (const junk of [null, undefined, "layout", 3, [stored]])
    expect(parseChapterLayout(junk, words.length)).toBeNull();
});

test("a stored heading names a block of the text and one of six levels", () => {
  const parse = (heading: unknown) =>
    parseChapterLayout({ unit: "paragraph", paragraphs: [0, 3], sentences: [0, 3], headings: [heading] }, 6)?.headings;
  for (const heading of [
    { paragraph: 0, level: 1 },
    { paragraph: 1, level: 6 },
  ])
    expect(parse(heading)).toEqual([heading]);
  for (const heading of [
    null,
    "Title",
    {},
    { paragraph: -1, level: 1 },
    { paragraph: 2, level: 1 },
    { paragraph: 0.5, level: 1 },
    { paragraph: "0", level: 1 },
    { paragraph: 0, level: 0 },
    { paragraph: 0, level: 7 },
    { paragraph: 0, level: 1.5 },
    { paragraph: 0, level: "1" },
  ])
    expect(parse(heading), JSON.stringify(heading)).toBeUndefined();
  expect(parseChapterLayout({ unit: "paragraph", paragraphs: [0], sentences: [0], headings: "none" }, 6)).toBeNull();
});

test("a heading is kept when it opens a block, at levels 1 to 6, in reading order", () => {
  const headings = (...given: [offset: number, level: number][]) =>
    buildChapterLayout("abcdef", [0, 2, 4], { headings: given.map(([offset, level]) => ({ offset, level })) }).headings;
  expect(headings([4, 6], [0, 1])).toEqual([
    { paragraph: 0, level: 1 },
    { paragraph: 2, level: 6 },
  ]);
  expect(headings([1, 1], [0, 0], [2, 7], [4, 1.5])).toBeUndefined();
});

test("an address outside the chapter is its nearest edge", () => {
  const words = "One. Two.Three.";
  const small = buildChapterLayout(words, [0, 9]);
  expect(sentenceCount(small, -1)).toBe(0);
  expect(sentenceCount(small, 2)).toBe(0);
  expect(addressAt(small, -5)).toEqual({ paragraph: 0, sentence: 0 });
  expect(offsetOf(small, words.length, { paragraph: -1, sentence: -1 })).toBe(0);
  expect(offsetOf(small, words.length, { paragraph: 1, sentence: 1 })).toBe(words.length);
  expect(offsetOf(small, words.length, { paragraph: 2, sentence: 0 })).toBe(words.length);
  expect(sentenceEndAt(small, words.length, -5)).toBe(5);
  expect(sentenceEndAt(small, words.length, 500)).toBe(words.length);
});

test("a bounded read stops on the last sentence its budget holds, to the character", () => {
  const words = "One. Two.Three.";
  const small = buildChapterLayout(words, [0, 9]);
  const read = (from: number, budget: number, to?: number) => {
    const { start, end, next } = readWindow(small, words.length, { from, to, budget });
    return [words.slice(start, end), next];
  };
  expect(read(0, 8)).toEqual(["One. ", 5]);
  expect(read(0, 9)).toEqual(["One. Two.", 9]);
  expect(read(0, 14)).toEqual(["One. Two.", 9]);
  expect(read(0, 15)).toEqual([words, null]);
  // Never nothing: a sentence longer than the budget is read whole.
  expect(read(6, 0)).toEqual(["Two.", 9]);
  expect(read(-3, 1)).toEqual(["One. ", 5]);
  // A range ends with the sentence holding its last character.
  expect(read(0, 100, 5)).toEqual(["One. ", null]);
  expect(read(0, 100, 6)).toEqual(["One. Two.", null]);
  expect(read(0, 100, 0)).toEqual(["", null]);
  expect(read(9, 100, 9)).toEqual(["", null]);
});

test("the blocks of a range are the ones it touches, cut to it", () => {
  const small = buildChapterLayout("One. Two.Three.", [0, 9]);
  expect(blocksIn(small, 2, 9)).toEqual([{ paragraph: 0, start: 2, end: 9 }]);
  expect(blocksIn(small, 2, 10)).toEqual([
    { paragraph: 0, start: 2, end: 9 },
    { paragraph: 1, start: 9, end: 10 },
  ]);
  expect(blocksIn(small, 9, 15)).toEqual([{ paragraph: 1, start: 9, end: 15 }]);
  expect(blocksIn(small, 4, 4)).toEqual([]);
});
