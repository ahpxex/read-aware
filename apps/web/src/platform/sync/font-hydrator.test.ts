import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { onAppEvent } from "../app-events";
import type { BlobFetcher } from "./cover-hydrator";
import { hydrateMissingFonts, releaseRemovedUserFontFiles, stopFontHydration } from "./font-hydrator";

const START = 1_800_000_000_000;
const SECOND = 1_000;
const font = (id: string) => ({ fontId: id, blobKey: `userfont:${id}` });

let native: NativeShell;
let warn: ReturnType<typeof spyOn>;

beforeEach(() => {
  jest.useFakeTimers({ now: START });
  native = installNativeShell()
    .answer("user_fonts_removal_backlog", [])
    .answer("user_font_blob_backlog", [font("serif")]);
  warn = spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  stopFontHydration();
  jest.useRealTimers();
  warn.mockRestore();
  native.restore();
});

/** A relay that answers every fetch with the outcome the test sets, and remembers when it was asked. */
function relay(outcome: Awaited<ReturnType<BlobFetcher>> = { outcome: "missing" }) {
  const asked: Array<{ key: string; at: number }> = [];
  const state = { outcome, asked };
  const fetchBlob: BlobFetcher = async (key) => {
    asked.push({ key, at: Date.now() - START });
    return state.outcome;
  };
  return Object.assign(state, { fetchBlob });
}

/** Lets a pass the retry timer started run to its end: every step of it is a resolved promise. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
}

/** Advances the clock to `at` (since the start), running what falls due. */
async function until(at: number): Promise<void> {
  jest.advanceTimersByTime(at - (Date.now() - START));
  await settle();
}

test("a missing font is asked for again after 15 seconds, then twice as long each time, up to 5 minutes", async () => {
  const peer = relay();
  expect(await hydrateMissingFonts(peer.fetchBlob)).toBe(0);
  const waits = [15, 30, 60, 120, 240, 300, 300];
  let due = 0;
  for (const [index, wait] of waits.entries()) {
    due += wait * SECOND;
    await until(due - 1);
    expect(peer.asked).toHaveLength(index + 1);
    await until(due);
    expect(peer.asked.at(-1)).toEqual({ key: "userfont:serif", at: due });
    expect(peer.asked).toHaveLength(index + 2);
  }
});

test("another sync cycle does not ask early, and new events from a peer reset the wait", async () => {
  const peer = relay();
  await hydrateMissingFonts(peer.fetchBlob);
  await until(5 * SECOND);
  await hydrateMissingFonts(peer.fetchBlob);
  expect(peer.asked).toHaveLength(1);
  await hydrateMissingFonts(peer.fetchBlob, { reset: true });
  expect(peer.asked.map((ask) => ask.at)).toEqual([0, 5 * SECOND]);
  // The wait starts over at 15 seconds from the reset pass.
  await until(20 * SECOND - 1);
  expect(peer.asked).toHaveLength(2);
  await until(20 * SECOND);
  expect(peer.asked).toHaveLength(3);
});

test("bytes that land are announced per font and end the retries", async () => {
  native.answer("user_font_blob_backlog", [font("serif"), font("mono")]);
  const landed: string[] = [];
  const off = onAppEvent("user-fonts-changed", ({ fontId }) => void landed.push(fontId));
  const peer = relay({ outcome: "fetched" });
  expect(await hydrateMissingFonts(peer.fetchBlob)).toBe(2);
  off();
  expect(landed).toEqual(["serif", "mono"]);
  await until(10 * 60 * SECOND);
  expect(peer.asked).toHaveLength(2);
});

test("an unreachable relay is retried like a missing font; a signed-out or switched-off sync is not", async () => {
  native.answer("user_font_blob_backlog", [font("serif"), font("mono")]);
  const unreachable = relay({ outcome: "failed", reason: "unreachable" });
  await hydrateMissingFonts(unreachable.fetchBlob);
  expect(unreachable.asked).toHaveLength(2);
  await until(15 * SECOND);
  expect(unreachable.asked).toHaveLength(4);
  stopFontHydration();

  for (const outcome of [{ outcome: "unavailable" }, { outcome: "failed", reason: "unauthenticated" }] as const) {
    const refused = relay(outcome);
    // Nothing in this pass can succeed: the second font is not even asked for.
    expect(await hydrateMissingFonts(refused.fetchBlob)).toBe(0);
    await until(Date.now() - START + 10 * 60 * SECOND);
    expect(refused.asked).toHaveLength(1);
  }
});

test("a call during a pass runs one more pass after it instead of a second one beside it", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let active = 0;
  let most = 0;
  const asked: string[] = [];
  const fetchBlob: BlobFetcher = async (key) => {
    asked.push(key);
    most = Math.max(most, ++active);
    await gate;
    active -= 1;
    return { outcome: "fetched" };
  };
  const first = hydrateMissingFonts(fetchBlob);
  expect(await hydrateMissingFonts(fetchBlob)).toBe(0);
  expect(await hydrateMissingFonts(fetchBlob)).toBe(0);
  release();
  expect(await first).toBe(1);
  await settle();
  expect(asked).toHaveLength(2);
  expect(most).toBe(1);
});

test("stopping drops the scheduled retry", async () => {
  const peer = relay();
  await hydrateMissingFonts(peer.fetchBlob);
  stopFontHydration();
  await until(10 * 60 * SECOND);
  expect(peer.asked).toHaveLength(1);
});

test("fonts another device removed release their files before anything is downloaded", async () => {
  native.answer("user_fonts_removal_backlog", ["gone"]).answer("user_fonts_release_files", null);
  await hydrateMissingFonts(relay({ outcome: "fetched" }).fetchBlob);
  expect(native.calls.map((call) => call.command)).toEqual([
    "user_fonts_removal_backlog",
    "user_fonts_release_files",
    "user_font_blob_backlog",
  ]);
  expect(native.callsTo("user_fonts_release_files")).toEqual([{ ids: ["gone"] }]);
});

test("a store failure ends the pass without failing the sync cycle, and the next call starts a new one", async () => {
  native.fail("user_font_blob_backlog", "db/error", "locked");
  const peer = relay({ outcome: "fetched" });
  expect(await hydrateMissingFonts(peer.fetchBlob)).toBe(0);
  expect(warn).toHaveBeenCalled();
  native.answer("user_font_blob_backlog", [font("serif")]);
  expect(await hydrateMissingFonts(peer.fetchBlob)).toBe(1);
});

test("a local removal releases the bytes at once, leaving a failure to the cleanup backlog", async () => {
  native.answer("user_fonts_release_files", null);
  await releaseRemovedUserFontFiles([]);
  expect(native.calls).toEqual([]);
  await releaseRemovedUserFontFiles(["a", "b"]);
  expect(native.callsTo("user_fonts_release_files")).toEqual([{ ids: ["a", "b"] }]);
  native.fail("user_fonts_release_files", "db/error", "busy");
  await releaseRemovedUserFontFiles(["c"]);
  expect(warn).toHaveBeenCalled();
});
