import { describe, expect, test } from "bun:test";
import type { Id } from "@read-aware/core";
import { createInMemoryDeps, type InMemorySeed } from "../testing/fixtures";
import { buildBookTextTools } from "./book-text-tools";
import { buildModelTools } from "./registry";
import { buildSpoilerAccessTools, SPOILER_ACCESS_TOOL } from "./spoiler-access";
import { createAgentTurnState } from "./turn-state";

const BOOK = "fence-book" as Id;
const scope = { kind: "book", bookId: BOOK } as const;

function setup(fenceAt?: number, seed: Pick<InMemorySeed, "spoilerAccess"> = {}) {
  const { deps, stores } = createInMemoryDeps({
    ...seed,
    books: [{ id: BOOK, title: "Fenced Novel", status: "reading", narrativity: "narrative" }],
    chapters: {
      [BOOK]: [
        { title: "One", text: "safe early text about the harbor lighthouse" },
        { title: "Two", text: "still safe text" },
        { title: "Three", text: "the secret killer is revealed here" },
      ],
    },
  });
  const state = createAgentTurnState();
  if (fenceAt !== undefined) {
    state.spoilerFence = { throughChapterIndex: fenceAt };
    state.spoilerProtected = true;
  }
  const tools = Object.fromEntries(
    [...buildBookTextTools(scope, deps, state), ...buildSpoilerAccessTools(scope, deps, state)].map((tool) => [
      tool.name,
      tool,
    ]),
  );
  return { deps, stores, state, tools };
}

function text(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content[0]?.text ?? "";
}

describe("spoiler fence", () => {
  test("read_chapter beyond the fence is refused and names the way to ask", async () => {
    const { read_chapter } = setup(1).tools;
    await expect(read_chapter!.execute("r1", { chapterIndex: 2 })).rejects.toThrow(SPOILER_ACCESS_TOOL);
    expect(text(await read_chapter!.execute("r2", { chapterIndex: 1 }))).toContain("still safe text");
  });

  test("a tool argument opens nothing", async () => {
    const { read_chapter, search_book_text } = setup(1).tools;
    await expect(read_chapter!.execute("r", { chapterIndex: 2, confirmSpoiler: true })).rejects.toThrow(
      "beyond the reader's position",
    );
    const clamped = JSON.parse(
      text(await search_book_text!.execute("s", { queries: ["killer"], confirmSpoiler: true })),
    );
    expect(clamped.totalHits).toBe(0);
  });

  test("a viewport boundary closes the unread remainder of the current chapter", async () => {
    const { read_chapter, search_book_text } = setup(-1).tools;
    await expect(read_chapter!.execute("r-current", { chapterIndex: 0 })).rejects.toThrow(
      "beyond the reader's position",
    );
    const clamped = JSON.parse(text(await search_book_text!.execute("s-current", { queries: ["lighthouse"] })));
    expect(clamped.totalHits).toBe(0);
    expect(clamped.throughChapterIndex).toBe(-1);
  });

  test("no fence means no restrictions, and no card to ask", async () => {
    const { tools } = setup(undefined);
    expect(text(await tools.read_chapter!.execute("r4", { chapterIndex: 2 }))).toContain("secret killer");
    expect(tools[SPOILER_ACCESS_TOOL]).toBeUndefined();
  });
});

describe("request_spoiler_access", () => {
  test("the reader's approval opens every fenced read for the rest of the reply", async () => {
    const { tools, stores, state } = setup(1, { spoilerAccess: "approve" });
    const answer = JSON.parse(text(await tools[SPOILER_ACCESS_TOOL]!.execute("ask", { topic: "who the killer is" })));
    expect(answer.allowed).toBe(true);
    expect(stores.interactions).toEqual([
      expect.objectContaining({ kind: "permission", action: "reveal-spoilers", subject: "who the killer is" }),
    ]);
    expect(state.spoilersAllowed).toBe(true);
    expect(text(await tools.read_chapter!.execute("r", { chapterIndex: 2 }))).toContain("secret killer");
    const open = JSON.parse(text(await tools.search_book_text!.execute("s", { queries: ["killer"] })));
    expect(open.totalHits).toBeGreaterThan(0);
  });

  test("a declined card keeps the fence and is not raised again in the same reply", async () => {
    const { tools, stores, state } = setup(1);
    const first = JSON.parse(text(await tools[SPOILER_ACCESS_TOOL]!.execute("ask", { topic: "the ending" })));
    expect(first.allowed).toBe(false);
    const second = JSON.parse(text(await tools[SPOILER_ACCESS_TOOL]!.execute("again", { topic: "the ending" })));
    expect(second.allowed).toBe(false);
    expect(stores.interactions).toHaveLength(1);
    expect(state.spoilersAllowed).toBe(false);
    await expect(tools.read_chapter!.execute("r", { chapterIndex: 2 })).rejects.toThrow("beyond the reader's position");
  });

  test("the model always holds the card while the book is protected", () => {
    const { deps, state } = setup(1);
    expect(buildModelTools(scope, deps, state).map((tool) => tool.name)).toContain(SPOILER_ACCESS_TOOL);
    state.spoilerProtected = false;
    state.spoilerFence = undefined;
    expect(buildModelTools(scope, deps, state).map((tool) => tool.name)).not.toContain(SPOILER_ACCESS_TOOL);
    expect(
      buildModelTools({ kind: "global", threadId: "g" }, deps, createAgentTurnState()).map((tool) => tool.name),
    ).not.toContain(SPOILER_ACCESS_TOOL);
  });
});

describe("set_spoiler_protection", () => {
  function protectionSetup(
    book: Partial<InMemorySeed["books"] extends (infer B)[] | undefined ? B : never>,
    seed: Pick<InMemorySeed, "spoilerProtectionOff"> = {},
  ) {
    const { deps, stores } = createInMemoryDeps({
      ...seed,
      books: [{ id: BOOK, title: "Fenced Novel", status: "reading", ...book }],
      chapters: {
        [BOOK]: [
          { title: "One", text: "safe early text about the harbor lighthouse" },
          { title: "Two", text: "still safe text" },
          { title: "Three", text: "the secret killer is revealed here" },
        ],
      },
    });
    const state = createAgentTurnState();
    const tools = Object.fromEntries(buildModelTools(scope, deps, state).map((tool) => [tool.name, tool] as const));
    return { deps, stores, state, tools };
  }
  const position = { throughChapterIndex: 1, readerChapterIndex: 1 };
  const cards = (stores: ReturnType<typeof createInMemoryDeps>["stores"]) =>
    stores.interactions.filter((request) => request.kind === "permission").map((request) => request.action);

  test("turning protection off confirms once, then opens the rest of the reply", async () => {
    const { deps, stores, state, tools } = protectionSetup({ narrativity: "narrative" });
    state.spoilerProtected = true;
    state.spoilerFence = state.positionFence = position;
    const result = JSON.parse(text(await tools.set_spoiler_protection!.execute("off", { enabled: false })));
    expect(result).toMatchObject({ protected: false, changed: true });
    expect(cards(stores)).toEqual(["turn-off-spoiler-protection"]);
    expect((await deps.library.getBook(BOOK))?.spoilerSensitive).toBe(false);
    expect(state.spoilersAllowed).toBe(true);
    expect(state.spoilerProtectionChanged).toBe(true);
    expect(text(await tools.read_chapter!.execute("r", { chapterIndex: 2 }))).toContain("secret killer");
    // Saying it again is not a second card.
    await tools.set_spoiler_protection!.execute("again", { enabled: false });
    expect(cards(stores)).toEqual(["turn-off-spoiler-protection"]);
  });

  test("a declined card keeps the book protected and the fence up", async () => {
    const { deps, state, tools } = protectionSetup({ narrativity: "narrative" }, { spoilerProtectionOff: "decline" });
    state.spoilerProtected = true;
    state.spoilerFence = state.positionFence = position;
    const result = JSON.parse(text(await tools.set_spoiler_protection!.execute("off", { enabled: false })));
    expect(result).toMatchObject({ protected: true, changed: false });
    expect((await deps.library.getBook(BOOK))?.spoilerSensitive).toBeUndefined();
    expect(state.spoilerAccessDeclined).toBe(true);
    await expect(tools.read_chapter!.execute("r", { chapterIndex: 2 })).rejects.toThrow("beyond the reader's position");
  });

  test("turning protection on needs no card and fences the rest of the reply at the reader's position", async () => {
    const { deps, stores, state, tools } = protectionSetup({ narrativity: "narrative", spoilerSensitive: false });
    state.positionFence = position;
    state.bookMemoryBoundary = { kind: "all" };
    expect(text(await tools.read_chapter!.execute("before", { chapterIndex: 2 }))).toContain("secret killer");
    const result = JSON.parse(text(await tools.set_spoiler_protection!.execute("on", { enabled: true })));
    expect(result).toMatchObject({ protected: true, changed: true });
    expect(cards(stores)).toEqual([]);
    expect((await deps.library.getBook(BOOK))?.spoilerSensitive).toBe(true);
    expect(state).toMatchObject({
      spoilerProtected: true,
      spoilerFence: position,
      bookMemoryBoundary: { kind: "before", chapterIndex: 1 },
      spoilerProtectionChanged: true,
    });
    await expect(tools.read_chapter!.execute("after", { chapterIndex: 2 })).rejects.toThrow(
      "beyond the reader's position",
    );
  });

  test("an unclassified book stays unclassified when the reader turns protection off", async () => {
    const { deps, tools } = protectionSetup({});
    await tools.set_spoiler_protection!.execute("off", { enabled: false });
    const book = await deps.library.getBook(BOOK);
    expect(book?.spoilerSensitive).toBe(false);
    expect(book?.narrativity).toBeUndefined();
  });

  test("asking to stop on an already protected book changes nothing", async () => {
    const { state, tools } = protectionSetup({ narrativity: "narrative", spoilerSensitive: true });
    state.spoilerProtected = true;
    state.spoilerFence = state.positionFence = position;
    const result = JSON.parse(text(await tools.set_spoiler_protection!.execute("on", { enabled: true })));
    expect(result).toMatchObject({ protected: true, changed: false });
    expect(state.spoilerProtectionChanged).toBeFalsy();
  });

  test("only a book thread offers it", () => {
    const { deps } = createInMemoryDeps({});
    const names = buildModelTools({ kind: "global", threadId: "g" }, deps, createAgentTurnState()).map((t) => t.name);
    expect(names).not.toContain("set_spoiler_protection");
  });
});
