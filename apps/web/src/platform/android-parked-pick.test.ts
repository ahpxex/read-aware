import { expect, test } from "bun:test";
import { AppError } from "@read-aware/core";
import { awaitParkedPick, type ParkedPickChannel } from "./android-parked-pick";

/** A native side that parks the given results, one per poll, for the generation it was started with. */
function parked(results: ((generation: number) => string | null)[]) {
  let generation = 0;
  let polls = 0;
  const channel: ParkedPickChannel = {
    start(request) {
      generation = request;
    },
    take() {
      const next = results[polls++];
      return next ? next(generation) : null;
    },
  };
  return { channel, polls: () => polls };
}

test("a result parked by an abandoned pick is skipped, and the current pick's lines are returned", async () => {
  const native = parked([
    () => null,
    (generation) => `${generation - 1}\ncontent://old/abandoned.epub`,
    (generation) => `${generation}\ncontent://new/one.epub\ncontent://new/two.pdf\n`,
  ]);
  expect(await awaitParkedPick(native.channel)).toEqual(["content://new/one.epub", "content://new/two.pdf"]);
  expect(native.polls()).toBe(3);
});

test("a pick the user cancelled resolves to no files", async () => {
  const native = parked([(generation) => `${generation}`]);
  expect(await awaitParkedPick(native.channel)).toEqual([]);
});

test("a native failure line rejects as unavailable, with its message", async () => {
  const native = parked([(generation) => `${generation}\n__ERROR__:No activity found to handle Intent`]);
  const failure = await awaitParkedPick(native.channel).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(AppError);
  expect((failure as AppError).code).toBe("ui/unavailable");
  expect((failure as AppError).message).toContain("No activity found to handle Intent");
});

test("an aborted pick stops polling", async () => {
  const native = parked([]);
  const controller = new AbortController();
  const pick = awaitParkedPick(native.channel, controller.signal);
  controller.abort();
  const failure = await pick.catch((error: unknown) => error);
  expect((failure as Error).name).toBe("AbortError");
  const polls = native.polls();
  await new Promise((resolve) => setTimeout(resolve, 700));
  expect(native.polls()).toBe(polls);
  expect(polls).toBe(0);
});
