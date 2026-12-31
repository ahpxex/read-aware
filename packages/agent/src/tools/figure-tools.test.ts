/** What a figure takes, what it refuses and says about it, and where its items lead. */
import { describe, expect, test } from "bun:test";
import { figureText, type Figure, type Id } from "@read-aware/core";
import { createInMemoryDeps } from "../testing/fixtures";
import type { FigureInput } from "./figure-input";
import { buildFigureTools, DRAW_FIGURE_TOOL, figureFromToolDetails, PRESENT_BOOK_IMAGE_TOOL } from "./figure-tools";
import { createAgentTurnState, type AgentTurnState } from "./turn-state";

const BOOK = "book" as Id;
const book = { kind: "book", bookId: BOOK } as const;
const paragraphs = (chapter: number) =>
  Array.from({ length: 4 }, (_, index) => `Chapter ${chapter}, paragraph ${index} says something.`).join("\n\n");
const seeded = () =>
  createInMemoryDeps({
    books: [
      { id: BOOK, title: "The House", author: "A. Writer" },
      { id: "other" as Id, title: "The Garden", author: "B. Writer" },
    ],
    chapters: {
      [BOOK]: [0, 1, 2].map((index) => ({ title: `Chapter ${index}`, text: paragraphs(index) })),
      other: [{ title: "Spring", text: "Seeds first.\n\nThen rain." }],
    },
  }).deps;

function drawer(state: AgentTurnState = createAgentTurnState(), scope: Parameters<typeof buildFigureTools>[0] = book) {
  const tool = buildFigureTools(scope, seeded(), state).find((entry) => entry.name === DRAW_FIGURE_TOOL)!;
  return async (input: FigureInput): Promise<Figure> =>
    figureFromToolDetails((await tool.execute("draw", input)).details)!;
}
const events = (...at: { chapterIndex?: number; paragraph?: number; bookId?: string }[]): FigureInput => ({
  kind: "timeline",
  title: "What happened",
  items: at.map((place, index) => ({ when: `Day ${index + 1}`, text: `Event ${index + 1}`, ...place })),
});

describe("what a figure is made of", () => {
  test("an outline becomes a tree, and a skipped level hangs under the nearest item above", async () => {
    const figure = await drawer()({
      kind: "map",
      title: "The argument",
      items: [
        { text: "First", depth: 1 },
        { text: "Why", depth: 3 },
        { text: "How", depth: 2 },
        { text: "Second", depth: 1 },
      ],
    });
    expect(figure).toEqual({
      kind: "map",
      title: "The argument",
      branches: [{ text: "First", children: [{ text: "Why" }, { text: "How" }] }, { text: "Second" }],
    });
    expect(figureText(figure)).toBe("**The argument**\n\n- First\n  - Why\n  - How\n- Second");
  });

  test("links name items by their text; two relations of one pair share one line", async () => {
    const figure = await drawer()({
      kind: "relations",
      title: "The family",
      items: [{ text: "Anna", main: true }, { text: "Boris" }, { text: "Clara" }],
      links: [
        { from: "Anna", to: "Boris", label: "sister" },
        { from: "boris", to: "Anna", label: "heir" },
        { from: "Clara", to: "Anna" },
      ],
    });
    expect(figure).toMatchObject({
      links: [
        { from: 0, to: 1, label: "sister / heir" },
        { from: 2, to: 0 },
      ],
    });
  });

  test("steps without links follow one another, and a loop may close", async () => {
    const steps = { kind: "flow", title: "A spiral", items: ["a", "b", "c"].map((text) => ({ text })) } as const;
    expect(await drawer()({ ...steps, items: [...steps.items] })).toMatchObject({
      links: [
        { from: 0, to: 1 },
        { from: 1, to: 2 },
      ],
    });
    expect(
      await drawer()({
        ...steps,
        items: [...steps.items],
        links: [
          { from: "a", to: "b" },
          { from: "b", to: "a" },
          { from: "b", to: "c" },
        ],
      }),
    ).toMatchObject({ links: { length: 3 } });
  });

  test("values keep their unit, and several lines stand side by side in words", async () => {
    const trend = await drawer()({
      kind: "trend",
      title: "Wages",
      unit: "$",
      items: [
        { line: "Paris", when: "1800", value: 3 },
        { line: "Paris", when: "1850", value: 4.5 },
        { line: "London", when: "1800", value: 5 },
        { line: "London", when: "1850", value: 8 },
      ],
    });
    expect(figureText(trend)).toBe(
      "**Wages**\n\n|  | Paris | London |\n| --- | --- | --- |\n| 1800 | $3 | $5 |\n| 1850 | $4.5 | $8 |",
    );
  });

  test("emoji never reach a figure", async () => {
    expect(await drawer()({ ...events({}, {}, {}), title: "Days \u{1F389}" })).toMatchObject({ title: "Days" });
  });
});

describe("what a figure refuses", () => {
  const refused: [string, FigureInput, RegExp][] = [
    ["too little to draw", events({}, {}), /needs 3 items/],
    ["too much to read", events(...Array.from({ length: 21 }, () => ({}))), /at most 20/],
    [
      "a link to nobody",
      {
        kind: "relations",
        title: "People",
        items: [{ text: "A" }, { text: "B" }, { text: "C" }],
        links: [{ from: "A", to: "D" }],
      },
      /"D" is not the text of any item/,
    ],
    [
      "somebody no one is linked to",
      {
        kind: "relations",
        title: "People",
        items: [{ text: "A" }, { text: "B" }, { text: "C" }],
        links: [{ from: "A", to: "B" }],
      },
      /Nothing links C/,
    ],
    [
      "a bar without a number",
      { kind: "bars", title: "Sizes", items: [{ text: "A", value: 1 }, { text: "B" }] },
      /"B" needs a number/,
    ],
    [
      "a paragraph where a label belongs",
      { kind: "map", title: "Long", items: [{ text: "x".repeat(81) }, { text: "b" }, { text: "c" }] },
      /longer than 80/,
    ],
    ["a chapter the book does not have", events({ chapterIndex: 9 }, {}, {}), /chapterIndex 9 is not in the book/],
  ];
  for (const [name, input, reason] of refused)
    test(name, async () => {
      await expect(drawer()(input)).rejects.toThrow(reason);
    });

  test("a fourth figure in one reply", async () => {
    const draw = drawer();
    for (let count = 0; count < 3; count++) await draw(events({}, {}, {}));
    await expect(draw(events({}, {}, {}))).rejects.toThrow("already has 3 figures");
  });
});

describe("where an item leads", () => {
  test("to its chapter, and to its paragraph in the book's own words", async () => {
    const figure = await drawer()(events({ chapterIndex: 1, paragraph: 2 }, { chapterIndex: 0 }, {}));
    expect(figure.kind === "timeline" && figure.events.map((event) => event.source)).toEqual([
      {
        bookId: BOOK,
        chapterIndex: 1,
        chapterTitle: "Chapter 1",
        quote: "Chapter 1, paragraph 2 says something.",
      },
      { bookId: BOOK, chapterIndex: 0, chapterTitle: "Chapter 0" },
      undefined,
    ]);
  });

  test("in the global conversation, to the book each item names", async () => {
    const draw = drawer(createAgentTurnState(), { kind: "global", threadId: "g" });
    const figure = await draw({
      ...events({ chapterIndex: 0 }, { chapterIndex: 0, bookId: "other" }, {}),
      bookId: BOOK,
    });
    expect(figure.kind === "timeline" && figure.events.map((event) => event.source?.bookId)).toEqual([
      BOOK,
      "other",
      undefined,
    ]);
  });

  test("never past the reader's position, until the reader opens it", async () => {
    const state = createAgentTurnState();
    const readTo = paragraphs(1).indexOf("Chapter 1, paragraph 2");
    state.spoilerFence = { throughChapterIndex: 0, readerChapterIndex: 1, readerChapterThrough: readTo };
    const draw = drawer(state);
    await draw(events({ chapterIndex: 0 }, { chapterIndex: 1, paragraph: 1 }, {}));
    for (const beyond of [{ chapterIndex: 1, paragraph: 2 }, { chapterIndex: 2 }])
      await expect(draw(events({}, {}, beyond))).rejects.toThrow("beyond the reader's position");
    state.spoilersAllowed = true;
    await draw(events({}, {}, { chapterIndex: 2 }));
  });
});

test("a book's own picture is checked again behind the fence and shown with its place", async () => {
  const deps = seeded();
  const image = { bookId: BOOK as string, contentVersion: "v1", sectionIndex: 3, index: 2 };
  const asked: unknown[] = [];
  deps.bookText.listImages = async (input) => {
    asked.push(input);
    return {
      ...image,
      status: "available",
      items: [{ image, alt: "A plan", location: { bookId: BOOK, contentVersion: "v1", cfi: "epubcfi(/6/2)" } }],
      total: 3,
      nextOffset: null,
    };
  };
  deps.bookText.locate = async () => ({
    start: { chapterIndex: 1, offset: 0 },
    end: { chapterIndex: 1, offset: 1 },
  });
  const state = createAgentTurnState();
  state.spoilerFence = { throughChapterIndex: 1, readerChapterIndex: 2 };
  const show = buildFigureTools(book, deps, state).find((entry) => entry.name === PRESENT_BOOK_IMAGE_TOOL)!;
  const result = await show.execute("show", { image, caption: "The house from above" });
  expect(asked).toEqual([
    { bookId: BOOK, contentVersion: "v1", sectionIndex: 3, offset: 2, limit: 1, throughChapterIndex: 1 },
  ]);
  expect(figureFromToolDetails(result.details)).toEqual({
    kind: "picture",
    title: "The house from above",
    image,
    place: "Chapter 1",
    location: { bookId: BOOK, contentVersion: "v1", cfi: "epubcfi(/6/2)" },
  });
  await expect(show.execute("other", { image: { ...image, bookId: "other" }, caption: "x" })).rejects.toThrow(
    "belongs to another book",
  );
});
