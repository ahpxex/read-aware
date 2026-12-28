import { causalActor, actorCause, eventCause } from "../platform/domain-actor";
import { expect, test } from "bun:test";
import { ConversationRuntime } from "./conversation-runtime";

test("conversation clear blocks new turns and waits for the aborted turn's final persistence", async () => {
  const errors: unknown[] = [],
    runtime = new ConversationRuntime((error) => errors.push(error));
  let finish!: () => void,
    aborted = false,
    cleared = false;
  const work = new Promise<void>((resolve) => {
    finish = resolve;
  });
  runtime.track(
    "thread-a",
    () => {
      aborted = true;
    },
    work,
  );
  expect(runtime.canStart("thread-a")).toBe(false);
  const origin = causalActor("plugin:clear");
  const clearing = runtime.quiesce(
    "thread-a",
    async () => {
      cleared = true;
    },
    undefined,
    origin,
  );
  expect(aborted).toBe(true);
  expect(cleared).toBe(false);
  await expect(runtime.quiesce("thread-a", async () => {})).rejects.toMatchObject({ code: "ui/unavailable" });
  expect(runtime.canStart("thread-b")).toBe(true);
  finish();
  await clearing;
  expect(eventCause(runtime.provenance())).toBe(actorCause(origin));
  expect(cleared).toBe(true);
  expect(runtime.canStart("thread-a")).toBe(true);
  expect(errors).toEqual([]);
});
test("old session disposal cannot remove a replacement and cancelled/failed drains do not clear", async () => {
  const runtime = new ConversationRuntime(() => {}),
    changes: number[] = [];
  const off = runtime.observe(() => changes.push(runtime.revision));
  const old = runtime.bind({ kind: "book", id: "b1" });
  const current = runtime.bind({ kind: "book", id: "b1" });
  old.dispose();
  current.update({ loading: false, streaming: true, messageCount: 2 });
  const snapshot = runtime.snapshot();
  snapshot[0].messageCount = 9;
  expect(runtime.snapshot()[0].messageCount).toBe(2);
  let reject!: (error: unknown) => void;
  runtime.track(
    "b1",
    () => {},
    new Promise<void>((_, fail) => {
      reject = fail;
    }),
  );
  let cleared = false;
  const clear = runtime.quiesce("b1", async () => {
    cleared = true;
  });
  reject(Error("disk write failed"));
  await expect(clear).rejects.toThrow("disk write failed");
  expect(cleared).toBe(false);
  expect(runtime.canStart("b1")).toBe(true);
  const abort = new AbortController();
  abort.abort(Error("cancelled"));
  await expect(
    runtime.quiesce(
      "b1",
      async () => {
        cleared = true;
      },
      abort.signal,
    ),
  ).rejects.toThrow("cancelled");
  off();
  const count = changes.length;
  current.dispose();
  expect(changes).toHaveLength(count);
  expect(runtime.snapshot()).toEqual([]);
});

test("what waits to start does so once every turn and save in flight has settled, whatever their outcome", async () => {
  const runtime = new ConversationRuntime(() => {});
  const started: string[] = [];
  await runtime.whenFree("thread-a", () => void started.push("at once"));
  expect(started).toEqual(["at once"]);
  let failSave!: (error: unknown) => void;
  runtime.track("thread-a", () => {}, new Promise<void>((_, reject) => (failSave = reject)));
  const first = Promise.withResolvers<void>();
  expect(runtime.isWaited("thread-a")).toBe(false);
  // The first sets off a turn of its own; the second waits for that as well.
  const waiting = [
    runtime.whenFree("thread-a", () => {
      started.push("first");
      runtime.track("thread-a", () => {}, first.promise);
    }),
    runtime.whenFree("thread-a", () => void started.push("second")),
  ];
  expect(runtime.isWaited("thread-a")).toBe(true);
  expect(runtime.isWaited("thread-b")).toBe(false);
  failSave(Error("database is locked"));
  await waiting[0];
  await Bun.sleep(0);
  expect(started).toEqual(["at once", "first"]);
  expect(runtime.isWaited("thread-a")).toBe(true);
  first.resolve();
  await waiting[1];
  expect(started).toEqual(["at once", "first", "second"]);
  expect(runtime.isWaited("thread-a")).toBe(false);
  expect(runtime.canStart("thread-a")).toBe(true);
});

test("a stop or a clear is counted, so that what waited for the last turn knows it was let go", async () => {
  const runtime = new ConversationRuntime(() => {});
  const turn = Promise.withResolvers<void>();
  runtime.track("thread-a", () => turn.resolve(), turn.promise);
  const asked = runtime.haltCount("thread-a");
  const cleared = Promise.withResolvers<void>();
  const clear = runtime.quiesce("thread-a", () => cleared.promise);
  let started = false;
  const waiting = runtime.whenFree("thread-a", () => (started = true));
  await Bun.sleep(0);
  // The turn has ended; the clear is still at work.
  expect(started).toBe(false);
  cleared.resolve();
  await Promise.all([clear, waiting]);
  expect(started).toBe(true);
  expect(runtime.haltCount("thread-a")).not.toBe(asked);
  expect(runtime.haltCount("thread-b")).toBe(0);
});
