import { expect, test } from "bun:test";
import { deviceStanding } from "./sync-devices";

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const HOUR = 3_600_000;
const seen = (hoursAgo: number) => ({ lastSeenAt: new Date(NOW - hoursAgo * HOUR).toISOString() });
const facts = {
  moment: { kind: "settled", except: 0 },
  unsentChanges: 0,
  booksMissing: 0,
  lastSyncAt: NOW - HOUR,
  now: NOW,
} as const;
const offline = { kind: "failing", left: 3, reason: null, resumes: null } as const;

test("a device in use has everything, all but some books, or what was here before the connection went", () => {
  expect(deviceStanding(seen(1), facts)).toEqual({ kind: "ready" });
  expect(deviceStanding(seen(1), { ...facts, booksMissing: 3 })).toEqual({ kind: "missing", books: 3 });
  expect(deviceStanding(seen(1), { ...facts, moment: offline, unsentChanges: 2, booksMissing: 3 })).toEqual({
    kind: "behind",
    since: NOW - HOUR,
  });
  // Offline with nothing written since: the other device lacks only the books.
  expect(deviceStanding(seen(1), { ...facts, moment: offline, booksMissing: 3 })).toEqual({
    kind: "missing",
    books: 3,
  });
});

test("nothing is there from a device that has not synced yet", () => {
  expect(deviceStanding(seen(1), { ...facts, moment: offline, lastSyncAt: null })).toEqual({
    kind: "behind",
    since: null,
  });
});

test("a device not opened for days catches up when it is, whatever waits here", () => {
  expect(deviceStanding(seen(23), facts)).toEqual({ kind: "ready" });
  expect(deviceStanding(seen(73), { ...facts, moment: offline, unsentChanges: 2 })).toEqual({ kind: "away", days: 3 });
});
