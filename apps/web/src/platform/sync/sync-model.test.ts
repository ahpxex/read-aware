/**
 * Model-based sync: random devices, writes, delivery orders, faults, crashes
 * and sign-outs over the relay (in process) and over WebDAV, each run healed
 * and synced to quiescence, then checked against what was written
 * (tests/helpers/sync-model.ts says exactly what is checked).
 *
 * The defaults keep `bun test` quick. Run longer with
 *   SYNC_MODEL_CASES=2000 bun test src/platform/sync/sync-model.test.ts
 * and replay a reported failure with SYNC_MODEL_SEED=<seed>. A failure prints
 * its shrunk scenario; paste it into a named test below and fix the bug.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { type Backend, modelRunSettings, runScenario, scenarioArbitrary } from "@tests/helpers/sync-model";

const settings = modelRunSettings(25);
/** A long run gets the time it needs; the default run stays well inside. */
const timeoutMs = Math.max(60_000, settings.numRuns * 2_000);

for (const backend of ["relay", "webdav"] satisfies Backend[]) {
  describe(`random sync histories over ${backend} converge`, () => {
    test(
      "every device ends with every event once, every file intact, and nothing left to move",
      async () => {
        await fc.assert(
          fc.asyncProperty(scenarioArbitrary(backend, settings.maxCommands), async (scenario) => {
            await runScenario(scenario);
          }),
          { numRuns: settings.numRuns, seed: settings.seed, verbose: 1 },
        );
      },
      timeoutMs,
    );
  });
}

describe("histories a random run once broke", () => {
  // Each is a shrunk counterexample, replayed exactly. The name says what
  // broke; the fix's commit says why.

  test("a WebDAV server answering 507 to a font's file takes it once it has room again", async () => {
    await runScenario({
      backend: "webdav",
      batchSize: 2,
      tightQuota: false,
      commands: [
        { t: "write", dev: 3, kind: "font", n: 0 },
        { t: "start", dev: 1, op: "sync", n: 0 },
        { t: "deliver", pick: 0, fate: "full" },
        { t: "deliver", pick: 0, fate: "ok" },
      ],
    });
  });

  test("the cycle that finds a full WebDAV server has room again does not still report it full", async () => {
    await runScenario({
      backend: "webdav",
      batchSize: 2,
      tightQuota: false,
      commands: [
        { t: "write", dev: 3, kind: "import", n: 0 },
        { t: "write", dev: 3, kind: "import", n: 0 },
        { t: "start", dev: 1, op: "sync", n: 0 },
        { t: "deliver", pick: 0, fate: "full" },
        { t: "deliver", pick: 0, fate: "full" },
        { t: "write", dev: 0, kind: "note", n: 0 },
      ],
    });
  });

  test("a refused file's probe that lands behind newer files does not leave the server reported full", async () => {
    await runScenario({
      backend: "webdav",
      batchSize: 2,
      tightQuota: false,
      commands: [
        { t: "write", dev: 1, kind: "import", n: 0 },
        { t: "write", dev: 1, kind: "font", n: 0 },
        { t: "start", dev: 1, op: "sync", n: 0 },
        { t: "write", dev: 1, kind: "import", n: 0 },
        { t: "deliver", pick: 0, fate: "full" },
        { t: "deliver", pick: 0, fate: "full" },
        { t: "write", dev: 1, kind: "import", n: 0 },
        { t: "write", dev: 1, kind: "import", n: 0 },
        { t: "write", dev: 0, kind: "note", n: 0 },
      ],
    });
  });

  test("a WebDAV device that dies after reading a batch it owed resumes where it stood", async () => {
    await runScenario({
      backend: "webdav",
      batchSize: 3,
      tightQuota: false,
      commands: [
        { t: "write", dev: 0, kind: "note", n: 0 },
        { t: "write", dev: 0, kind: "note", n: 0 },
        { t: "write", dev: 0, kind: "note", n: 0 },
        { t: "write", dev: 0, kind: "bignote", n: 0 },
        { t: "write", dev: 0, kind: "note", n: 0 },
        { t: "write", dev: 0, kind: "bignote", n: 0 },
        { t: "start", dev: 0, op: "sync", n: 0 },
        { t: "deliver", pick: 0, fate: "ok" },
        { t: "deliver", pick: 0, fate: "ok" },
        { t: "deliver", pick: 0, fate: "torn" },
        { t: "deliver", pick: 0, fate: "ok" },
        { t: "deliver", pick: 0, fate: "ok" },
        { t: "deliver", pick: 0, fate: "lose" },
        { t: "write", dev: 0, kind: "note", n: 0 },
        { t: "write", dev: 0, kind: "note", n: 0 },
        { t: "deliver", pick: 0, fate: "lose" },
        { t: "deliver", pick: 0, fate: "ok" },
        { t: "deliver", pick: 0, fate: "ok" },
        { t: "join" },
        { t: "deliver", pick: 0, fate: "lose" },
        { t: "join" },
        { t: "start", dev: 3, op: "sync", n: 0 },
        { t: "crash", dev: 3, calls: 2 },
        { t: "deliver", pick: 0, fate: "ok" },
        { t: "deliver", pick: 0, fate: "ok" },
        { t: "deliver", pick: 0, fate: "torn" },
      ],
    });
  });

  test("a font two devices upload at once stays whole when one of the uploads is torn", async () => {
    await runScenario({
      backend: "webdav",
      batchSize: 2,
      tightQuota: false,
      commands: [
        { t: "join" },
        { t: "write", dev: 1, kind: "font", n: 271 },
        { t: "write", dev: 2, kind: "font", n: 607 },
        { t: "write", dev: 0, kind: "note", n: 0 },
        { t: "start", dev: 0, op: "sync", n: 0 },
        { t: "start", dev: 2, op: "sync", n: 0 },
        { t: "deliver", pick: 3, fate: "ok" },
        { t: "start", dev: 1, op: "sync", n: 0 },
        { t: "deliver", pick: 21, fate: "ok" },
        { t: "deliver", pick: 16, fate: "ok" },
        { t: "deliver", pick: 0, fate: "ok" },
        { t: "deliver", pick: 0, fate: "ok" },
        { t: "deliver", pick: 0, fate: "ok" },
        { t: "deliver", pick: 0, fate: "ok" },
        { t: "deliver", pick: 22, fate: "ok" },
        { t: "deliver", pick: 32, fate: "ok" },
        { t: "deliver", pick: 1, fate: "truncate" },
        { t: "write", dev: 1, kind: "note", n: 0 },
        { t: "write", dev: 1, kind: "font", n: 742 },
        { t: "write", dev: 2, kind: "unfont", n: 0 },
        { t: "tier", paid: false },
      ],
    });
  });

  test("a cover chosen twice while the previous one uploads still replaces it on the relay", async () => {
    await runScenario({
      backend: "relay",
      batchSize: 2,
      tightQuota: false,
      commands: [
        { t: "write", dev: 0, kind: "import", n: 0 },
        { t: "start", dev: 0, op: "sync", n: 0 },
        { t: "write", dev: 0, kind: "cover", n: 0 },
        { t: "deliver", pick: 0, fate: "ok" },
        { t: "deliver", pick: 0, fate: "ok" },
        { t: "deliver", pick: 0, fate: "ok" },
        { t: "deliver", pick: 0, fate: "ok" },
        { t: "write", dev: 0, kind: "cover", n: 735 },
        { t: "write", dev: 0, kind: "cover", n: 735 },
        { t: "deliver", pick: 0, fate: "ok" },
      ],
    });
  });

  test("a device that bootstraps over its own unconfirmed font keeps the font's file", async () => {
    const report = await runScenario({
      backend: "relay",
      batchSize: 2,
      tightQuota: false,
      commands: [
        { t: "join" },
        { t: "write", dev: 2, kind: "font", n: 0 },
        ...Array.from({ length: 6 }, () => ({ t: "write" as const, dev: 0, kind: "note" as const, n: 0 })),
      ],
    });
    expect(report.blobs).toBe(1);
  });
});
