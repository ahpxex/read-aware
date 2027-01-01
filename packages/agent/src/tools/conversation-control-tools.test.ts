import { expect, test } from "bun:test";
import { createInMemoryDeps } from "../testing/fixtures";
import type { ThreadScope } from "../thread-scope";
import { buildConversationControlTools } from "./conversation-control-tools";
import { buildAgentTools } from "./registry";

test("conversation mutation requires explicit approval for clear and refuses its executing thread", async () => {
  const { deps, stores } = createInMemoryDeps({
      turns: { "global:thread-other": [{ id: "t", role: "user", content: "On\n Seneca", createdAt: "" }] },
    }),
    calls: unknown[] = [];
  const threads = [{ id: "thread-other", title: "", updatedAt: "" }];
  deps.conversationControl.listThreads = async () => threads;
  deps.conversationControl.clear = async (target) => {
    calls.push(target);
    return { status: "completed", target };
  };
  const tool = buildConversationControlTools({ kind: "global", threadId: "thread-current" }, deps).find(
    (t) => t.name === "manage_conversation",
  )!;
  const target = { kind: "global", id: "thread-other" };
  await tool.execute("clear", { action: "clear", target });
  expect(stores.interactions[0]).toMatchObject({
    kind: "permission",
    action: "clear-conversation",
    // An untitled conversation goes by how it began; the reader never sees an id.
    subject: "On Seneca",
  });
  expect(calls).toEqual([target]);
  deps.interactions.request = async () => ({ optionId: "decline" });
  await tool.execute("decline", { action: "clear", target });
  expect(calls).toHaveLength(1);
  await expect(
    tool.execute("self", { action: "clear", target: { kind: "global", id: "thread-current" } }),
  ).rejects.toMatchObject({ code: "ui/unavailable" });
  await expect(
    tool.execute("bad", { action: "select", target: { kind: "global", id: "book-id" } }),
  ).rejects.toMatchObject({ code: "ui/invalid-target" });
});

test("clearing names the conversation, and asks nothing when there is nothing to clear", async () => {
  const { deps, stores } = createInMemoryDeps({
    books: [
      { id: "talked", title: "Emma" },
      { id: "silent", title: "Persuasion" },
    ],
    turns: {
      "book:talked": [{ id: "t", role: "user", content: "Who is Knightley?", createdAt: "" }],
      "global:thread-named": [{ id: "t", role: "user", content: "Hello", createdAt: "" }],
    },
  });
  deps.conversationControl.listThreads = async () => [{ id: "thread-named", title: "On Seneca", updatedAt: "" }];
  const tool = buildConversationControlTools({ kind: "global", threadId: "here" }, deps)[0]!;
  const clear = (kind: string, id: string) => tool.execute("clear", { action: "clear", target: { kind, id } });
  await clear("book", "talked");
  await clear("global", "thread-named");
  expect(stores.interactions).toMatchObject([{ subject: "Emma" }, { subject: "On Seneca" }]);
  expect(JSON.stringify(await clear("book", "silent"))).toContain("no messages");
  await expect(clear("book", "nobody")).rejects.toMatchObject({ code: "library/book-not-found" });
  await expect(clear("global", "thread-nobody")).rejects.toMatchObject({ code: "ui/invalid-target" });
  expect(stores.interactions).toHaveLength(2);
});

test("a book's conversation manages no other", () => {
  const { deps } = createInMemoryDeps();
  expect(buildConversationControlTools({ kind: "book", bookId: "book" }, deps)).toEqual([]);
});

test("the global conversations are listed latest first, with the one asking marked", async () => {
  const { deps } = createInMemoryDeps();
  deps.conversationControl.listThreads = async () => [
    { id: "old", title: "On Seneca", updatedAt: "2026-12-01T00:00:00Z" },
    { id: "here", title: "What to read next", updatedAt: "2027-01-01T00:00:00Z" },
  ];
  const family = (scope: ThreadScope) =>
    buildAgentTools(scope, deps).find((tool) => tool.name === "query_conversation")!;
  const answer = await family({ kind: "global", threadId: "here" }).execute("list", {
    request: { operation: "threads" },
  });
  expect(JSON.parse((answer.content[0] as { text: string }).text)).toEqual({
    threads: [
      { id: "here", title: "What to read next", updatedAt: "2027-01-01T00:00:00Z", current: true },
      { id: "old", title: "On Seneca", updatedAt: "2026-12-01T00:00:00Z" },
    ],
    total: 2,
    nextOffset: null,
  });
  await expect(
    family({ kind: "book", bookId: "book" }).execute("list", { request: { operation: "threads" } }),
  ).rejects.toThrow("Validation failed");
});
