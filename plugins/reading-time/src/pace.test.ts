import { expect, test } from "bun:test";
import { bookMinutes, ordinaryMinutes, readerPace } from "./pace";

test("a text's ordinary length follows its script", () => {
  expect(ordinaryMinutes(4000, "话说天下大势分久必合")).toBe(10);
  expect(ordinaryMinutes(14_000, "It was the best of times")).toBe(10);
  // Half and half stands between the two.
  expect(ordinaryMinutes(4000, "天下 of 大势 to")).toBeCloseTo(2000 / 400 + 2000 / 1400);
  expect(ordinaryMinutes(1400, "")).toBe(1);
});

test("without any reading the ordinary pace stands, and it gives way as reading adds up", () => {
  expect(readerPace([])).toBe(1);
  // A book of 300 ordinary minutes, half read in twice that time.
  const slow = { length: 300, share: 0.5, minutes: 300 };
  expect(readerPace([slow])).toBeCloseTo((30 + 300) / (30 + 150));
  expect(readerPace([slow, slow, slow, slow, slow, slow])).toBeCloseTo(1.97, 1);
});

test("a book that was leafed through or left open does not count", () => {
  expect(readerPace([{ length: 300, share: 1, minutes: 10 }])).toBe(1);
  expect(readerPace([{ length: 300, share: 0.01, minutes: 400 }])).toBe(1);
});

test("the book itself tells more than the others once enough of it is read", () => {
  expect(bookMinutes(300, { share: 0, minutes: 0 }, 1.5)).toBe(450);
  const read = bookMinutes(300, { share: 0.9, minutes: 270 }, 1.5)!;
  expect(read).toBeGreaterThan(300);
  expect(read).toBeLessThan(320);
});

test("a book without text is told only by its own reading", () => {
  expect(bookMinutes(null, { share: 0.1, minutes: 12 }, 1.5)).toBe(120);
  expect(bookMinutes(null, { share: 0.01, minutes: 12 }, 1.5)).toBeNull();
  expect(bookMinutes(null, { share: 0.1, minutes: 2 }, 1.5)).toBeNull();
});
