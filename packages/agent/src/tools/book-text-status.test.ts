import { describe, expect, test } from "bun:test";
import type { BookTextSnapshot, Id } from "@read-aware/core";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildBookTextTools } from "./book-text-tools";

const BOOK = "status-book" as Id;

type TextState = BookTextSnapshot;

function getTocWith(state: Pick<TextState, "status" | "text">) {
  const { deps } = createInMemoryDeps({
    books: [{ id: BOOK, title: "Scanned Thing", status: "reading" }],
    chapters: { [BOOK]: [] },
  });
  const bookText = {
    ...deps.bookText,
    prepare: async (): Promise<TextState> => ({
      bookId: BOOK,
      contentVersion: "sha256:test",
      chapterCount: 0,
      progress: { total: 1, completed: 1, failed: 0, unsupported: 0 },
      ...state,
    }),
  };
  const built = buildBookTextTools({ kind: "book", bookId: BOOK }, { ...deps, bookText });
  return built.find((tool) => tool.name === "get_toc")!;
}

function text(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content[0]?.text ?? "";
}

describe("get_toc text-state honesty", () => {
  test("a textless book says so instead of returning a bare empty list", async () => {
    const payload = JSON.parse(text(await getTocWith({ status: "ready", text: "textless" }).execute("t1", {})));
    expect(payload.textState.text).toBe("textless");
    expect(payload.note).toContain("no extractable text");
  });

  test("a book still being prepared reports it", async () => {
    const payload = JSON.parse(text(await getTocWith({ status: "preparing", text: "unknown" }).execute("t2", {})));
    expect(payload.textState.status).toBe("preparing");
    expect(payload.note).toContain("still reading this book's text");
  });
});

test("asking for a book's text waits for it, and a book still being read is never answered as an empty one", async () => {
  for (const scope of [
    { kind: "book" as const, bookId: BOOK },
    { kind: "global" as const, threadId: "status-test" },
  ]) {
    const { deps } = createInMemoryDeps({
      books: [{ id: BOOK, title: "Long PDF", status: "reading" }],
      chapters: { [BOOK]: [{ title: "One", text: "The lighthouse keeper waited." }] },
    });
    const ready = deps.bookText.prepare;
    const asked: Array<{ id: Id; waitMs: number }> = [];
    let finished = false;
    deps.bookText.prepare = async (id, options) => {
      asked.push({ id, waitMs: options.waitMs });
      if (finished) return ready(id, options);
      return {
        bookId: id,
        contentVersion: "sha256:test",
        status: "preparing",
        text: "unknown",
        chapterCount: 0,
        progress: { total: 900, completed: 120, failed: 0, unsupported: 0 },
      };
    };
    const listed = deps.bookText.getToc;
    deps.bookText.getToc = async (id) => (finished ? listed(id) : []);
    const calls = [
      ["get_toc", {}],
      ["read_chapter", { chapterIndex: 0 }],
      ["search_book_text", { queries: ["lighthouse"] }],
    ] as const;
    const run = async () =>
      Promise.all(
        calls.map(async ([name, input]) =>
          text(
            await buildBookTextTools(scope, deps)
              .find((tool) => tool.name === name)!
              .execute(name, { ...input, bookId: BOOK }),
          ),
        ),
      );
    for (const answer of await run()) {
      const { textState, note, hits } = JSON.parse(answer);
      expect(textState.progress).toEqual({ total: 900, completed: 120, failed: 0, unsupported: 0 });
      expect(note).toContain("says nothing about what the book contains");
      expect(hits).toBeUndefined();
    }
    expect(asked).toHaveLength(3);
    expect(asked.every(({ id, waitMs }) => id === BOOK && waitMs > 0)).toBe(true);
    finished = true;
    const [toc, chapter, found] = await run();
    expect(toc).toContain('"One"');
    expect(chapter).toContain("lighthouse keeper");
    expect(JSON.parse(found!).hits).toHaveLength(1);
  }
});

test("empty TOC preserves failed, unsupported, short-text and preparing distinctions", async () => {
  const { deps } = createInMemoryDeps();
  for (const [status, textPresence] of [
    ["partial", "available"],
    ["error", "unknown"],
    ["unsupported", "unknown"],
    ["preparing", "unknown"],
    ["ready", "available"],
  ] as const) {
    const tools = buildBookTextTools(
      { kind: "book", bookId: BOOK },
      {
        ...deps,
        bookText: {
          ...deps.bookText,
          getToc: async () => [],
          prepare: async () => ({
            bookId: BOOK,
            contentVersion: "v",
            status,
            text: textPresence,
            chapterCount: 0,
            progress: null,
            errorCode: "db/locked",
          }),
        },
      },
    );
    const run = tools.find((tool) => tool.name === "get_toc")!.execute("toc", {});
    if (status === "partial" || status === "error") await expect(run).rejects.toMatchObject({ code: "db/locked" });
    else expect(JSON.parse(text(await run)).textState).toMatchObject({ status, text: textPresence });
  }
});

test("a status read failure is not converted into an empty TOC", async () => {
  const { deps } = createInMemoryDeps();
  const error = Object.assign(new Error("read failed"), { code: "db/locked" });
  const tools = buildBookTextTools(
    { kind: "book", bookId: BOOK },
    {
      ...deps,
      bookText: {
        ...deps.bookText,
        getToc: async () => [],
        prepare: async () => {
          throw error;
        },
      },
    },
  );
  await expect(tools.find((tool) => tool.name === "get_toc")!.execute("toc", {})).rejects.toBe(error);
});

test("a book without text is not answered as a book that does not say so", async () => {
  const { deps } = createInMemoryDeps({
    books: [{ id: BOOK, title: "Scanned Thing", status: "reading" }],
    chapters: { [BOOK]: [] },
  });
  deps.bookText.prepare = async () => ({
    bookId: BOOK,
    contentVersion: "sha256:test",
    status: "ready",
    text: "textless",
    chapterCount: 0,
    progress: { total: 1, completed: 1, failed: 0, unsupported: 0 },
  });
  const tools = buildBookTextTools({ kind: "book", bookId: BOOK }, deps);
  const run = (name: string, input: Record<string, unknown>) =>
    tools.find((tool) => tool.name === name)!.execute("call", input);
  const searched = JSON.parse(text(await run("search_book_text", { queries: ["harbour"] })));
  expect(searched.note).toContain("no text in it");
  expect(searched.textState.text).toBe("textless");
  await expect(run("read_chapter", { chapterIndex: 0 })).rejects.toThrow("no text in it");
});

test("a book that is not on the shelf is an error, whichever way its text is asked for", async () => {
  const { deps } = createInMemoryDeps({ books: [{ id: BOOK, title: "Book" }] });
  const tools = buildBookTextTools({ kind: "global", threadId: "status-test" }, deps);
  for (const [name, input] of [
    ["get_toc", {}],
    ["read_chapter", { chapterIndex: 0 }],
    ["search_book_text", { queries: ["harbour"] }],
  ] as const)
    await expect(
      tools.find((tool) => tool.name === name)!.execute("call", { ...input, bookId: "ghost" }),
    ).rejects.toMatchObject({ code: "library/book-not-found" });
});
