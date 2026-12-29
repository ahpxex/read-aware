import { expect, test } from "bun:test";
import { stackPiles } from "./piles";

const HOUR = 3_600_000;
const reading = (bookId: string, hours: number) => ({ bookId, ms: hours * HOUR, days: ["2026-12-01"] });
const heightOf = (pile: { height: number }[]) => pile.reduce((sum, { height }) => sum + height + 1, 0);

test("piles stand in proportion to the time of their months", () => {
  const { piles, height } = stackPiles([[reading("a", 40)], [reading("b", 20)], []]);
  expect(height).toBe(heightOf(piles[0]!));
  expect(height).toBeGreaterThan(270);
  expect(height).toBeLessThan(300);
  expect(heightOf(piles[1]!) / height).toBeCloseTo(0.5, 1);
  expect(piles[2]).toEqual([]);
});

test("a long read is a set of volumes, each as thin as a book", () => {
  const [pile] = stackPiles([[reading("a", 30), reading("b", 2)]]).piles;
  const set = pile!.filter(({ bookId }) => bookId === "a");
  expect(set.length).toBeGreaterThan(5);
  expect(set.map(({ part }) => part)).toEqual(set.map((_, index) => index));
  expect(new Set(set.map(({ width }) => width)).size).toBe(1);
  for (const { height } of pile!) expect(height).toBeLessThanOrEqual(30);
});

test("a little reading makes a low pile, not a slab", () => {
  const { height } = stackPiles([[reading("a", 0.5)]]);
  expect(height).toBeLessThan(20);
});

test("a book opened for a moment can still be seen", () => {
  const [pile] = stackPiles([[reading("a", 60), reading("b", 0.01)]]).piles;
  expect(pile!.at(-1)!.height).toBeGreaterThanOrEqual(4);
});

test("nothing read stacks nothing", () => {
  expect(stackPiles([[], []])).toEqual({ piles: [[], []], height: 0 });
});
