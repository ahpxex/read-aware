/**
 * The boot read of the reading time over the real IPC layer, with only the
 * native store answering (`reading_time_load` and the boot steps before it).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import {
  getReadingTimeHydrateFailure,
  getReadingTimeSnapshot,
  hydrateInterimProjections,
  type ReadingTimeWire,
} from "./interim-projections";

const NO_LEGACY_KV = { read: () => null, clear: () => {} };
const READ: ReadingTimeWire = {
  totals: [{ bookId: "walden", totalMs: 60_000, firstStartedAt: 1, lastReadAt: 2 }],
  daily: [],
  hourly: [],
  open: [],
};

let native: NativeShell;
beforeEach(() => {
  native = installNativeShell()
    // Boot's other steps: the vocabulary handoff and closing sessions a crash left open.
    .answer("vocabulary_migrate_to_plugin_documents", 0)
    .answer("reading_sessions_pending", []);
});
afterEach(async () => {
  // The snapshot is module state every later suite boots from: leave it read, and empty.
  native.answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] });
  await hydrateInterimProjections(NO_LEGACY_KV);
  native.restore();
});

test("a boot read of the reading time that fails is remembered as a failure, not as no reading", async () => {
  native.fail("reading_time_load", "db/locked", "database is locked");
  await hydrateInterimProjections(NO_LEGACY_KV);

  expect(getReadingTimeHydrateFailure()).not.toBeNull();
  expect(getReadingTimeSnapshot().totals).toEqual([]);

  native.answer("reading_time_load", READ);
  await hydrateInterimProjections(NO_LEGACY_KV);
  expect(getReadingTimeHydrateFailure()).toBeNull();
  expect(getReadingTimeSnapshot()).toEqual(READ);
});
