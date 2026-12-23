import { expect, test } from "bun:test";
import { actorCause, causalActor, eventCause, saveActorSource } from "@/platform/domain-actor";
import { AppError } from "@read-aware/core";
import { EnrichmentQueue, type EnrichmentRequest } from "./enrichment-queue";

test("background enrichment is serial, queued flags coalesce and running requests join", async () => {
  const gate = Promise.withResolvers<void>(),
    calls: EnrichmentRequest[] = [];
  const queue = new EnrichmentQueue(
    async (request) => {
      calls.push({ ...request });
      if (request.bookId === "a") await gate.promise;
      return { reason: null };
    },
    () => {},
  );
  const a = queue.enqueue({ bookId: "a", cover: true, metadata: false });
  expect(queue.snapshot("a").phase).toBe("queued");
  await Bun.sleep(0);
  expect(queue.snapshot("a").phase).toBe("running");
  expect(queue.enqueue({ bookId: "a", cover: true, metadata: false })).toBe(a);
  const first = causalActor("plugin:fixture"),
    second = causalActor("user"),
    sources: object[] = [];
  const stop = queue.observe((id, source) => {
    if (id === "b") sources.push(source);
  });
  const b = queue.enqueue({ bookId: "b", cover: false, metadata: true, origin: first });
  expect(queue.enqueue({ bookId: "b", cover: true, metadata: false, origin: second })).toBe(b);
  expect(calls).toHaveLength(1);
  gate.resolve();
  await b.done;
  expect(calls[1]).toMatchObject({ bookId: "b", cover: true, metadata: true });
  const merged = actorCause(calls[1]!.origin);
  expect(saveActorSource(calls[1]!.origin!).paths).toEqual([
    ...saveActorSource(first).paths,
    ...saveActorSource(second).paths,
  ]);
  expect(eventCause(sources[0]!)).toEqual(actorCause(first));
  expect(eventCause(sources.at(-1)!)).toEqual(merged);
  expect(eventCause(queue.snapshot("b"))).toEqual(merged);
  stop();
  expect(queue.snapshot("a")).toMatchObject({ phase: "completed", errorCode: null });
  const external = queue.snapshot("b");
  external.phase = "failed";
  expect(queue.snapshot("b").phase).toBe("completed");
});

test("failures stay visible, skipped is not completed, and retries do not poison the queue", async () => {
  let fail = true;
  const errors: unknown[] = [];
  const queue = new EnrichmentQueue(
    async () => {
      if (fail) throw new AppError("fs/not-found", "file gone");
      return { reason: "source-unavailable" };
    },
    (error) => errors.push(error),
  );
  const request = { bookId: "a", cover: true, metadata: false };
  expect(await queue.enqueue(request).done).toMatchObject({ phase: "failed", errorCode: "fs/not-found" });
  fail = false;
  expect(await queue.enqueue(request).done).toMatchObject({
    phase: "skipped",
    reason: "source-unavailable",
    errorCode: null,
  });
  expect(errors).toHaveLength(1);
});

test("an already-parsed reader does not wait behind unrelated parsing or create another same-book writer", async () => {
  const gate = Promise.withResolvers<void>();
  const queue = new EnrichmentQueue(
    async () => {
      await gate.promise;
      return { reason: null };
    },
    () => {},
  );
  const background = queue.enqueue({ bookId: "a", cover: true, metadata: false });
  const open = queue.enqueue(
    { bookId: "b", cover: true, metadata: false },
    async () => ({ reason: "not-needed" }),
    true,
  );
  expect((await open.done).phase).toBe("skipped");
  expect(
    queue.enqueue(
      { bookId: "a", cover: true, metadata: false },
      async () => {
        throw Error("must join");
      },
      true,
    ),
  ).toBe(background);
  gate.resolve();
  await background.done;
});

test("a library of thousands queues whole, and what someone waits for goes ahead of the pass over all of it", async () => {
  const gate = Promise.withResolvers<void>();
  const ran: string[] = [];
  const errors: unknown[] = [];
  const queue = new EnrichmentQueue(
    async ({ bookId }) => {
      ran.push(bookId);
      if (ran.length === 1) await gate.promise;
      return { reason: null };
    },
    (error) => errors.push(error),
  );
  const pass = Array.from({ length: 3_000 }, (_, index) =>
    queue.enqueue({ bookId: `old-${index}`, cover: true, metadata: false, idle: true }),
  );
  await Bun.sleep(0);
  expect(ran).toEqual(["old-0"]);
  const imported = queue.enqueue({ bookId: "new", cover: true, metadata: false });
  // Asked for by name while its turn in the pass was far off.
  expect(queue.enqueue({ bookId: "old-2999", cover: true, metadata: false })).toBe(pass[2_999]!);
  gate.resolve();
  await Promise.all([imported.done, ...pass.map((entry) => entry.done)]);
  expect(ran.slice(0, 4)).toEqual(["old-0", "new", "old-2999", "old-1"]);
  expect(ran).toHaveLength(3_001);
  expect(errors).toEqual([]);
  // The last ones done are still known; the first have been let go of.
  expect(queue.snapshot("old-2998").phase).toBe("completed");
  expect(queue.snapshot("old-0").phase).toBe("idle");
});
