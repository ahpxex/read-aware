import { expect, test } from "bun:test";
import type { MemorySnapshot } from "@read-aware/core";
import { buildPluginContext } from "./plugin-context";
import { createMemoryDomain } from "@/domain/memory";
import { actorCause } from "@/platform/domain-actor";
import { installNativeShell } from "@tests/helpers/native-shell";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const revision = (n: number) => `mem1:${n.toString(16).padStart(64, "0")}`;

test.each(["all", "book"] as const)(
  "public memory %s-grant observations stop cross-plugin cycles without blocking independent user changes",
  async (mode) => {
    const records = new Map<string, MemorySnapshot>();
    let writes = 0;
    for (const id of ["a", "b"])
      records.set(id, {
        revision: revision(0),
        memory: {
          id,
          scope: "book:book",
          kind: "fact",
          content: "initial",
          importance: 0.5,
          evidenceCount: 1,
          pinned: false,
          status: "active",
          createdAt: "now",
          updatedAt: "now",
        },
      });
    const native = installNativeShell()
      .answer("local_device_get", { deviceId: "memory-reactions", lastHlcWallMs: null, lastHlcCounter: null })
      .answer("memory_inspect", (args: { id: string }) => structuredClone(records.get(args.id) ?? null))
      .answer("memory_commit", (args: any) => {
        const event = args.event,
          record = records.get(event.payload.memoryId)!;
        // A stale revision fails as the native store's compare-and-set does.
        if (record.revision !== args.expectedRevision) throw { code: "memory/conflict", message: "Concurrent change" };
        expect(event.type).toBe("memory.revised");
        expect(typeof event.origin).toBe("string");
        expect(event).not.toHaveProperty("cause");
        record.memory.content = event.payload.content;
        record.revision = revision(++writes);
        return { memoryId: record.memory.id, revision: record.revision };
      });
    const make = (id: string) => {
      const runtime = buildPluginContext(
        { id, name: id, version: "1", schemaVersion: 1, requires: {}, permissions: ["memory:write"] },
        "1",
        [],
        mode === "book" ? { mode: "book", bookId: "book" } : { mode: "all" },
      );
      runtime.lifecycle.promote();
      return runtime;
    };
    const a = make("memory-a"),
      b = make("memory-b"),
      ready = [deferred(), deferred()];
    let done = deferred(),
      cycles = 0,
      automatic = 0;
    const errors: unknown[] = [],
      roots: string[] = [];
    try {
      [a, b].forEach((runtime, index) => {
        const watched = index === 0 ? "a" : "b",
          target = index === 0 ? "b" : "a";
        let initial = true;
        runtime.context.domains.memory!.events.observe(
          { kind: "inspect", memoryId: watched },
          async (snapshot, delivery) => {
            try {
              expect("reaction" in snapshot).toBe(false);
              if (snapshot.status !== "ready" || snapshot.result.kind !== "inspect" || !snapshot.result.snapshot)
                throw Error("Expected memory");
              if (initial) {
                initial = false;
                ready[index]!.resolve();
                return;
              }
              if (delivery?.reaction?.status === "cycle") {
                expect(index).toBe(0);
                expect(() => runtime.context.withEvent(delivery)).toThrow(
                  expect.objectContaining({ code: "plugin/event-cycle" }),
                );
                cycles++;
                done.resolve();
                return;
              }
              const bound = runtime.context.withEvent(delivery);
              if (index === 0) roots.push(actorCause(runtime.reactions.actor(delivery!.reaction!))!.root);
              await Promise.resolve();
              const observed = await bound.domains.memory!.queries.get(target);
              await bound.domains.memory!.commands!.mutate({
                op: "correct",
                memoryId: target,
                expectedRevision: observed!.revision,
                content: `reaction:${++automatic}`,
              });
            } catch (error) {
              errors.push(error);
              ready[index]!.resolve();
              done.resolve();
            }
          },
        );
      });
      await Promise.all(ready.map((item) => item.promise));
      expect(errors).toEqual([]);
      const user = createMemoryDomain("user");
      for (let n = 0; n < 2; n++) {
        done = deferred();
        await user.commands.mutate({
          op: "correct",
          memoryId: "a",
          expectedRevision: records.get("a")!.revision,
          content: `user:${n}`,
        });
        await done.promise;
        expect(errors).toEqual([]);
        expect(cycles).toBe(n + 1);
        await Promise.all([a.reactions.drain(), b.reactions.drain()]);
      }
      expect(writes).toBe(6);
      expect(automatic).toBe(4);
      expect(roots).toHaveLength(2);
      expect(roots[0]).not.toBe(roots[1]);
    } finally {
      a.lifecycle.stop();
      b.lifecycle.stop();
      await Promise.all([a.lifecycle.drainCleanups(), b.lifecycle.drainCleanups()]);
      native.restore();
    }
  },
  20000,
);
