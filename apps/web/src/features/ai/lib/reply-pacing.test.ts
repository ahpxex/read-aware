import { expect, test } from "bun:test";
import type { ChatAssistantPart } from "./chat-types";
import {
  ARRIVAL_WINDOW_MS,
  FINISH_SECONDS,
  MAX_LAG_SECONDS,
  MIN_REVEAL_RATE,
  arrivalRate,
  proseLength,
  revealProse,
  revealRate,
} from "./reply-pacing";

const tool: ChatAssistantPart = { type: "tool", id: "t", tool: "search_book_text", state: "done" };
const card: ChatAssistantPart = { type: "reference", id: "r", reference: { kind: "books", books: [] } };
const parts: ChatAssistantPart[] = [
  { type: "thinking", text: "Plan." },
  tool,
  { type: "text", text: "Two books:" },
  card,
  { type: "text", text: "Both argue it." },
];

test("only prose counts toward the reveal", () => {
  expect(proseLength(parts)).toBe("Two books:".length + "Both argue it.".length);
});

test("the reveal cuts the prose in progress and holds back everything after it", () => {
  expect(revealProse(parts, 0)).toEqual([parts[0], tool]);
  expect(revealProse(parts, 3)).toEqual([parts[0], tool, { type: "text", text: "Two" }]);
  // The card waits until the sentence before it has been shown in full.
  expect(revealProse(parts, 10)).toEqual([parts[0], tool, parts[2], card]);
  expect(revealProse(parts, 14)).toEqual([parts[0], tool, parts[2], card, { type: "text", text: "Both" }]);
  expect(revealProse(parts, 1_000)).toEqual(parts);
});

test("the reveal never splits an emoji in half", () => {
  const emoji: ChatAssistantPart[] = [{ type: "text", text: "Hi 👋 there" }];
  expect(revealProse(emoji, 4)).toEqual([{ type: "text", text: "Hi " }]);
  expect(revealProse(emoji, 5)).toEqual([{ type: "text", text: "Hi 👋" }]);
});

test("arrival pace spreads what came in over the whole recent window", () => {
  const now = 10_000;
  const window = ARRIVAL_WINDOW_MS / 1000;
  expect(arrivalRate([], now)).toBe(0);
  // A single burst just now is not infinitely fast.
  expect(arrivalRate([{ at: now - 2, length: 300 }], now)).toBeCloseTo(300 / window);
  const samples = [
    { at: now - ARRIVAL_WINDOW_MS - 1_000, length: 50 },
    { at: now - 1_000, length: 100 },
    { at: now - 500, length: 350 },
  ];
  // Only what arrived inside the window counts.
  expect(arrivalRate(samples, now)).toBeCloseTo(300 / window);
});

test("the pace follows arrival, speeds up to bound the lag, and finishes quickly once the stream ended", () => {
  // A short backlog never crawls below the minimum pace.
  expect(revealRate({ backlog: 2, arrival: 0, ended: false })).toBe(MIN_REVEAL_RATE);
  // Arrival pace wins when the backlog is small for it.
  expect(revealRate({ backlog: 100, arrival: 300, ended: false })).toBe(300);
  // A burst far ahead is caught up within the maximum lag.
  expect(revealRate({ backlog: 800, arrival: 300, ended: false })).toBeCloseTo(800 / MAX_LAG_SECONDS);
  expect(revealRate({ backlog: 140, arrival: 0, ended: true })).toBeCloseTo(140 / FINISH_SECONDS);
});
