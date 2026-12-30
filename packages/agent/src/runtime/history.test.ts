import { expect, test } from "bun:test";
import { formatUserTurn, turnRecordsToMessages } from "./history";

test("words of an earlier reply are quoted as the assistant's own, after the book's and before the question", () => {
  expect(
    formatUserTurn(
      "A threshold to what?",
      [{ text: "the gate", chapter: "ch1" }],
      [{ text: "It marks\nthe threshold" }],
    ),
  ).toBe(
    [
      "> the gate\n> — ch1",
      "[The reader is replying to these words of your earlier answer:]\n> It marks\n> the threshold",
      "A threshold to what?",
    ].join("\n\n"),
  );
  // The quoted words alone are a turn.
  expect(formatUserTurn("", undefined, [{ text: "the threshold" }])).toEndWith("> the threshold");
  expect(formatUserTurn("Plain")).toBe("Plain");
});

test("a conversation read back keeps the passages and the replies each question quoted", () => {
  const records = [
    {
      role: "user" as const,
      content: "Why?",
      createdAt: "2026-12-22T00:00:00Z",
      attachments: [{ text: "BOOK WORDS" }],
      quotes: [{ text: "own words" }],
    },
  ];
  const read = JSON.stringify(turnRecordsToMessages(records, { api: "x", provider: "x", id: "x" } as never));
  expect(read).toContain("BOOK WORDS");
  expect(read).toContain("own words");
});
