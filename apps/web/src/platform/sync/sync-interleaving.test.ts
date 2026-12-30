/**
 * One device doing several things at the same blob, their steps in any order.
 *
 * A cycle and a download each read the store, ask the relay and write the
 * store again, and nothing keeps the reader, or the other of the two, from
 * changing the blob in between. specs/sync/device-blobs.qnt checks the rules
 * for every order of steps; here the engine itself runs under orders
 * fast-check picks, over the store model that follows the native one
 * (tests/helpers/sync-model-device.ts), and a broken order shrinks to the
 * fewest changes.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { expect, test } from "bun:test";
import fc from "fast-check";
import { ModelDevice } from "@tests/helpers/sync-model-device";
import { createSyncEngine, type SyncEngine, type SyncLocalStore, type SyncRelayApi } from "./sync-engine";
import { fakeRelay, testMasterKey } from "./sync-test-kit";

/** Orders tried. The nightly run raises it. */
const orders = { numRuns: Number(process.env.SYNC_INTERLEAVINGS ?? 3000) };

const KEY = "bookfile:b1";
const CHUNK = 16;
/** Contents of different sizes: whole and in parts, so that a HEAD tells them apart. */
const contents = [10, 20, 40].map((size, i) => new Uint8Array(size).fill(i + 1));

function engineOf(store: SyncLocalStore, relay: SyncRelayApi, device: ModelDevice): SyncEngine {
  return createSyncEngine({
    store,
    relay,
    masterKey: () => testMasterKey,
    observe: (stamps) => device.observe(stamps),
    blobChunkBytes: CHUNK,
    checkpointPublish: { minEvents: 1_000_000 },
  });
}

/**
 * Runs what is under way one step at a time: every store call, request and
 * answer waits for its turn. An order is a list of runs, "this one takes so
 * many steps, then that one": a race needs few switches at the right moment,
 * which choosing every step at random would hardly ever leave alone.
 */
class Turns {
  private readonly actor = new AsyncLocalStorage<number>();
  private readonly waiting = new Map<number, () => void>();
  private open = 0;

  /** Start `work` as actor `index`; its first step waits like the others. */
  start(index: number, work: () => Promise<unknown>): void {
    this.open += 1;
    this.actor.run(index, () => {
      // Whether it succeeds is not the point: a download may find the file
      // gone, a cycle may stop at it. What it leaves behind is.
      void this.step()
        .then(work)
        .catch(() => {})
        .finally(() => {
          this.open -= 1;
        });
    });
  }

  step(): Promise<void> {
    return new Promise((resolve) => this.waiting.set(this.actor.getStore() ?? -1, resolve));
  }

  private async take(actor: number): Promise<boolean> {
    const go = this.waiting.get(actor);
    if (!go) return false;
    this.waiting.delete(actor);
    go();
    await new Promise<void>((resolve) => setImmediate(resolve));
    return true;
  }

  async run(order: { actor: number; steps: number }[]): Promise<void> {
    for (const { actor, steps } of order) {
      for (let taken = 0; taken < steps && (await this.take(actor)); taken += 1);
    }
    while (this.open > 0) {
      const next = this.waiting.keys().next();
      if (next.done) throw new Error("something waits for nothing");
      while (await this.take(next.value));
    }
  }
}

/** `api` with each call waiting for its turn, and its answer for another. */
function inTurns<T extends object>(turns: Turns, api: T, answersTravel: boolean): T {
  const held = { ...api } as Record<string, unknown>;
  for (const [name, member] of Object.entries(api)) {
    if (typeof member !== "function") continue;
    held[name] = async (...args: unknown[]) => {
      await turns.step();
      const answer = await (member as (...args: unknown[]) => Promise<unknown>)(...args);
      if (answersTravel) await turns.step();
      if (name !== "openBlobDownload") return answer;
      const { nextPart, ...calls } = answer as Awaited<ReturnType<SyncLocalStore["openBlobDownload"]>>;
      return { ...inTurns(turns, calls, false), nextPart };
    };
  }
  return held as T;
}

/** Something that happens while the others are under way. */
const action = fc.oneof(
  { weight: 3, arbitrary: fc.constant({ do: "sync" } as const) },
  { weight: 3, arbitrary: fc.constant({ do: "download" } as const) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("choose" as const), content: fc.nat({ max: 2 }) }) },
  { weight: 1, arbitrary: fc.constant({ do: "remove" } as const) },
  { weight: 2, arbitrary: fc.constant({ do: "relay deletes" } as const) },
);
type Action = typeof action extends fc.Arbitrary<infer A> ? A : never;
const order = fc.array(fc.record({ actor: fc.nat({ max: 3 }), steps: fc.integer({ min: 1, max: 30 }) }), {
  maxLength: 8,
});

/** Orders that once went wrong (docs/development/testing.md, 「形式化模型」). */
const broke: ["not sent yet", number, Action[], { actor: number; steps: number }[]][] = [
  // Another file chosen while the first part is being read, and the first one again.
  [
    "not sent yet",
    1,
    [{ do: "sync" }, { do: "choose", content: 2 }, { do: "choose", content: 1 }, { do: "sync" }],
    [
      { actor: 0, steps: 11 },
      { actor: 1, steps: 1 },
      { actor: 0, steps: 2 },
    ],
  ],
];

test("whatever overlaps, the device keeps the last choice and the relay ends with it", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("not sent yet", "synced", "only on the relay"),
      fc.nat({ max: 2 }),
      fc.array(action, { minLength: 2, maxLength: 4 }),
      order,
      async (start, content, actions, runs) => {
        const relay = fakeRelay();
        const importer = new ModelDevice("importer", () => 1_000);
        importer.commitLocal("book.imported", { bookId: "b1", format: "epub" });
        importer.putBlob(KEY, contents[content]);
        if (start !== "not sent yet") await engineOf(importer.handle(), relay, importer).syncOnce();
        let device = importer;
        if (start === "only on the relay") {
          device = new ModelDevice("reader", () => 2_000);
          await engineOf(device.handle(), relay, device).syncOnce();
          expect(device.bytesOf(KEY)).toBeNull();
        }

        let chosen: Uint8Array | null = contents[content];
        let removed = false;
        let changed = false;
        const turns = new Turns();
        const engine = engineOf(inTurns(turns, device.handle(), false), inTurns(turns, relay, true), device);
        // One cycle at a time, as the scheduler runs them; downloads overlap.
        let cycle: Promise<unknown> = Promise.resolve();
        const run = async (act: (typeof actions)[number]): Promise<void> => {
          switch (act.do) {
            case "sync":
              // The failure is the earlier cycle's own (see Turns.start).
              cycle = cycle.catch(() => {}).then(() => engine.syncOnce());
              await cycle;
              break;
            case "download":
              await engine.fetchBlob(KEY);
              break;
            case "choose":
              if (removed) break;
              chosen = contents[act.content];
              changed = true;
              device.putBlob(KEY, chosen);
              break;
            case "remove":
              if (removed) break;
              removed = true;
              chosen = null;
              device.commitLocal("book.removed", { bookId: "b1" });
              break;
            case "relay deletes":
              await relay.deleteBlob?.(KEY);
          }
        };
        actions.forEach((act, index) => turns.start(index, () => run(act)));
        await turns.run(runs);

        // Undisturbed, the device settles.
        const quiet = engineOf(device.handle(), relay, device);
        for (let round = 0; round < 3; round += 1) await quiet.syncOnce();
        const held = device.bytesOf(KEY);
        if (removed) {
          expect(held).toBeNull();
          expect(relay.shelf.has(KEY)).toBe(false);
          return;
        }
        if (changed || start !== "only on the relay") expect(held).toEqual(chosen);
        else if (held) expect(held).toEqual(contents[content]);
        if (!held) return;
        expect(device.blobState(KEY)).toBe("synced");
        const other = new ModelDevice("other", () => 3_000);
        const peer = engineOf(other.handle(), relay, other);
        await peer.syncOnce();
        expect(await peer.fetchBlob(KEY)).toBe("fetched");
        expect(other.bytesOf(KEY)).toEqual(held);
      },
    ),
    { ...orders, examples: broke },
  );
});
