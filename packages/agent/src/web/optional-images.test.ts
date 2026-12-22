/** Optional images never hold an answer up: a fixed budget, a stop that stops, and a failure that is simply none. */
import { expect, test } from "bun:test";
import { firstUsablePage, optionalImages } from "./optional-images";

test("the first page that can be read wins over a faster failure; none readable is none", async () => {
  const slow = Promise.withResolvers<string>();
  const first = firstUsablePage([Promise.reject(new Error("404")), slow.promise, new Promise<string>(() => {})]);
  slow.resolve("page");
  expect(await first).toBe("page");
  expect(await firstUsablePage([Promise.reject(new Error("404")), Promise.reject(new Error("500"))])).toBeUndefined();
  expect(await firstUsablePage([])).toBeUndefined();
});

test("images that arrive within the budget are returned; a failed read is none", async () => {
  let given!: AbortSignal;
  expect(
    await optionalImages(async (signal) => {
      given = signal;
      expect(signal.aborted).toBe(false);
      return ["a.png"];
    }),
  ).toEqual(["a.png"]);
  // What is still under way for them is let go.
  expect(given.aborted).toBe(true);
  expect(await optionalImages(() => Promise.reject(new Error("offline")))).toBeUndefined();
});

test("a read past the budget is given up and told so, even when it does not listen", async () => {
  let given!: AbortSignal;
  const read = (signal: AbortSignal) => {
    given = signal;
    return new Promise<string[]>(() => {});
  };
  expect(await optionalImages(read, undefined, 1)).toBeUndefined();
  expect(given.aborted).toBe(true);
});

test("stopping the turn stops the read and is reported as a stop, not as no images", async () => {
  const turn = new AbortController();
  let given!: AbortSignal;
  const pending = optionalImages((signal) => {
    given = signal;
    turn.abort();
    return new Promise<string[]>(() => {});
  }, turn.signal);
  await expect(pending).rejects.toMatchObject({ code: "search/cancelled" });
  expect(given.aborted).toBe(true);

  let read = false;
  const late = optionalImages(async () => (read = true), AbortSignal.abort());
  await expect(late).rejects.toMatchObject({ code: "search/cancelled" });
  expect(read).toBe(false);
});
