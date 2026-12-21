import { expect, test } from "bun:test";
import { rememberedRead } from "./remembered-read";

test("a read is made once and its value shared, by callers at once and after", async () => {
  let reads = 0;
  const value = rememberedRead(async () => ++reads);
  expect(await Promise.all([value(), value()])).toEqual([1, 1]);
  expect(await value()).toBe(1);
  expect(reads).toBe(1);
});

test("a read that failed is not remembered: the next ask reads again", async () => {
  const results: Array<() => Promise<string>> = [
    () => Promise.reject(new Error("busy")),
    () => Promise.resolve("device-a"),
  ];
  const value = rememberedRead(() => results.shift()!());
  await expect(value()).rejects.toThrow("busy");
  expect(await value()).toBe("device-a");
  expect(await value()).toBe("device-a");
});
