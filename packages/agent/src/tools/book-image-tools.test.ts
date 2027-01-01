import { expect, test } from "bun:test";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildBookImageTools } from "./book-image-tools";
import { createAgentTurnState } from "./turn-state";
import { AppError } from "@read-aware/core";

test("stale image sources preserve the error code and give the model an executable discovery step", async () => {
  const { deps } = createInMemoryDeps();
  const stale = new AppError("reader/stale-location", "Book content revision changed");
  const fail = async () => {
    throw stale;
  };
  deps.bookText.listImages = fail;
  deps.bookText.readImageInput = fail;
  const initial = await deps.reader.getSession();
  deps.reader.getSession = async () => ({ ...initial, status: "ready", sessionId: "s", bookId: "book" });
  const image = { bookId: "book", contentVersion: "1.0", sectionIndex: 0, index: 0 };
  for (const scope of [
    { kind: "book", bookId: "book" },
    { kind: "global", threadId: "global" },
  ] as const) {
    for (const tool of buildBookImageTools(scope, deps)) {
      const params =
        tool.name === "list_book_images" ? { bookId: "book", contentVersion: "1.0", sectionIndex: 0 } : { image };
      await expect(tool.execute("stale", params)).rejects.toMatchObject({ code: "reader/stale-location" });
      await expect(tool.execute("stale", params)).rejects.toThrow(
        scope.kind === "book"
          ? 'get_toc with {"view":"navigation"}'
          : 'get_toc with {"bookId":"book","view":"navigation"}',
      );
    }
  }
  const denied = new AppError("memory/forbidden", "Access denied");
  deps.bookText.listImages = async () => {
    throw denied;
  };
  await expect(
    buildBookImageTools({ kind: "book", bookId: "book" }, deps)[0]!.execute("denied", {
      contentVersion: "1.0",
      sectionIndex: 0,
    }),
  ).rejects.toBe(denied);
});

test("image discovery keeps to what the reader has read, and cannot be told otherwise", async () => {
  const { deps } = createInMemoryDeps(),
    state = createAgentTurnState();
  state.spoilerFence = { throughChapterIndex: 0, readerChapterIndex: 1 };
  const query = { contentVersion: "v1", sectionIndex: 0 };
  const calls: unknown[] = [],
    signal = new AbortController().signal;
  deps.bookText.listImages = async (input, passed) => {
    calls.push([input, passed]);
    return { bookId: "book", ...query, status: "available", items: [], total: 0, nextOffset: null };
  };
  const list = buildBookImageTools({ kind: "book", bookId: "book" }, deps, state)[0]!;
  await list.execute("list", query, signal);
  const asked = { bookId: "book", ...query, offset: 0, limit: 20 };
  expect(calls).toEqual([[{ ...asked, throughChapterIndex: 0 }, signal]]);
  // An argument carries no permission: it is an unknown field.
  for (const extra of [{ confirmSpoiler: true }, { throughChapterIndex: 100 }])
    await expect(list.execute("list", { ...query, ...extra })).rejects.toMatchObject({ code: "library/invalid-query" });
  state.spoilersAllowed = true;
  await list.execute("list", query);
  expect(calls[1]).toEqual([asked, undefined]);
});

test("vision tool emits actual bounded image content, enforces reading scope and rejects text-only models", async () => {
  const { deps } = createInMemoryDeps(),
    state = createAgentTurnState();
  state.modelSupportsImages = true;
  state.spoilerFence = { throughChapterIndex: 0 };
  const image = { bookId: "book", contentVersion: "v1", sectionIndex: 0, index: 0 };
  const calls: unknown[] = [];
  deps.bookText.readImageInput = async (...args) => {
    calls.push(args);
    return { status: "ready", image: { image, alt: "" }, input: { mimeType: "image/png", data: "AAAA" } };
  };
  const read = buildBookImageTools({ kind: "book", bookId: "book" }, deps, state).find(
    (tool) => tool.name === "read_book_image",
  )!;
  const result = await read.execute("vision", { image });
  expect(result.content[1]).toEqual({ type: "image", mimeType: "image/png", data: "AAAA" });
  expect(result.content[0]).not.toHaveProperty("data");
  expect(calls[0]).toEqual(["book:book", { image, throughChapterIndex: 0 }, undefined]);
  await expect(read.execute("vision", { image, confirmSpoiler: true })).rejects.toMatchObject({
    code: "library/invalid-query",
  });
  await expect(read.execute("vision", { image: { ...image, bookId: "other" } })).rejects.toMatchObject({
    code: "memory/forbidden",
  });
  for (let i = 0; i < 3; i++) await read.execute("vision", { image });
  // Tool rebuild between requests must not reset the per-turn budget.
  await expect(
    buildBookImageTools({ kind: "book", bookId: "book" }, deps, state)
      .find((tool) => tool.name === "read_book_image")!
      .execute("again", { image }),
  ).rejects.toMatchObject({ code: "ai/image-budget-exceeded" });
  state.modelSupportsImages = false;
  await expect(read.execute("vision", { image })).rejects.toMatchObject({ code: "ai/image-unsupported" });
  expect(calls).toHaveLength(4);
});

test("tool discovery explains why vision is withheld for a text-only model", async () => {
  const { prepareHostTools, toolAvailability } = await import("./tool-availability");
  const { deps } = createInMemoryDeps(),
    state = createAgentTurnState();
  deps.bookText.readImageInput = async () => {
    throw new Error("not expected");
  };
  state.modelSupportsImages = false;
  const scope = { kind: "book" as const, bookId: "book" };
  const prepared = prepareHostTools(buildBookImageTools(scope, deps, state), scope, deps, state);
  expect(prepared.enabled.some((tool) => tool.name === "read_book_image")).toBe(false);
  expect(toolAvailability(prepared.all.find((tool) => tool.name === "read_book_image")!)).toEqual({
    state: "unavailable",
    reason: "model-image-unsupported",
  });
});
