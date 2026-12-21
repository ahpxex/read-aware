/**
 * Account sync over a network that fails: each device reaches the local
 * relay through its own lane of the fault proxy (faulty-sync.ts), which loses
 * answers, cuts connections, answers 5xx and 429 or takes a device offline,
 * and one device is killed in the middle of an upload. The heavier scenarios
 * (crashes in every phase, concurrent edits, backlogs, large books, a soak)
 * run nightly from `e2e/nightly`.
 */
import { afterAll, afterEach, beforeAll, describe, expect as assert, test } from "bun:test";
import { expect } from "@ahpx/understudy";
import { type Device, dataAndSync, expectConverged, FaultyRelay, outbox } from "./faulty-sync";
import { syncStatus } from "./sync";
import {
  BOOKS,
  BY_NOW,
  closeSettings,
  coverOf,
  DILEMMA,
  FIRST_EDITION,
  goTo,
  highlight,
  highlightListed,
  leaveReader,
} from "./ui";

const PUSH = { method: "POST", path: /^\/v1\/events$/ };
const star = (device: Device) =>
  device.app.getByRole("button", { name: `Star ${BOOKS.refactoring.title}`, exact: true });
const unstar = (device: Device) =>
  device.app.getByRole("button", { name: `Unstar ${BOOKS.refactoring.title}`, exact: true });

describe("two devices syncing through a network that fails in the middle of things", () => {
  let net: FaultyRelay;
  let first: Device;
  let second: Device;

  beforeAll(async () => {
    net = await FaultyRelay.start();
    [first, second] = await net.devicesOf(["first", { library: [BOOKS.refactoring.file] }], ["second"]);
  });
  afterAll(async () => {
    await net?.stop();
  });
  afterEach(async () => {
    for (const device of [first, second]) {
      device.lane.clear();
      device.lane.offline = false;
      await leaveReader(device.app);
      await goTo(device.app, "Library");
    }
  });

  test("each device connects through its own way to the relay", async () => {
    await first.connect("new");
    await second.connect("existing");
    await expect(coverOf(second.app, BOOKS.refactoring.title)).toBeVisible({ timeout: 30_000 });
  });

  test("a change whose answer is lost after the relay stored it arrives once, and is not sent twice", async () => {
    const lost = first.lane.inject(PUSH, { kind: "lose-response" });
    await highlight(first.app, BY_NOW, "mechanics");
    await lost.waitForHits();

    // The relay kept it: the other device hears of it and shows it.
    await goTo(second.app, "Notes");
    await expect(highlightListed(second.app, "mechanics")).toHaveCount(1, { timeout: 30_000 });

    // The device that never heard the answer sends it again; it lands once.
    await first.syncNow();
    assert(first.lane.exchanges(PUSH).length).toBeGreaterThanOrEqual(2);
    await expectConverged([first, second]);
    for (const device of [first, second]) {
      await goTo(device.app, "Notes");
      await expect(highlightListed(device.app, "mechanics")).toHaveCount(1);
    }
  });

  test("a relay that asks the device to come back in a moment is asked again then, not after the long back-off", async () => {
    const limited = first.lane.inject(PUSH, { kind: "status", status: 429, retryAfterSeconds: 2 });
    await highlight(first.app, DILEMMA, "instance variable");
    await limited.waitForHits();
    // Nothing is pressed and nothing else syncs: only the device's own retry
    // brings the change over.
    await goTo(second.app, "Notes");
    await expect(highlightListed(second.app, "instance variable")).toBeVisible({ timeout: 20_000 });
  });

  test("server errors and cut connections fail the sync with the reason, and the next sync catches up", async () => {
    first.lane.inject({}, { kind: "status", status: 503 }, { times: Number.POSITIVE_INFINITY });
    await star(first).click();
    const settings = await dataAndSync(first.app);
    await settings.getByRole("button", { name: "Sync now" }).click();
    await expect(syncStatus(first.app, settings)).toHaveText(
      "The sync server is temporarily unavailable. It will retry automatically.",
      { timeout: 30_000 },
    );
    await closeSettings(first.app);
    assert((await outbox(first.app)).events).toBeGreaterThan(0);

    // The server is back, but the next few connections are cut.
    first.lane.clear();
    first.lane.inject({}, { kind: "reset" }, { times: 3 });
    await first.syncNow();
    await expect(unstar(second)).toBeVisible({ timeout: 30_000 });
  });

  test("a device cut off from the network catches up by itself once it is back", async () => {
    second.lane.offline = true;
    await highlight(first.app, FIRST_EDITION, "Zurich");
    await first.expectSynced();
    await goTo(second.app, "Notes");
    await expect(highlightListed(second.app, "Zurich")).toHaveCount(0);

    second.lane.offline = false;
    await expect(highlightListed(second.app, "Zurich")).toBeVisible({ timeout: 90_000 });
  });

  test("a device killed while the relay's answer to its upload is on the way sends nothing twice when it is back", async () => {
    const held = first.lane.inject(PUSH, { kind: "hold" });
    await unstar(first).click();
    await held.waitForHits();
    // The relay has stored the change; the app dies before it hears so.
    await first.crashAndRelaunch();
    held.release();

    await expect(star(second)).toBeVisible({ timeout: 30_000 });
    await expect(star(first)).toBeVisible();
    const state = await expectConverged([first, second]);
    assert(state.books).toHaveLength(1);
    assert(state.books[0]?.starred).toBe(false);
    const marked = state.annotations.map((row) => row.text ?? "").sort((a, b) => a.localeCompare(b));
    assert(marked).toEqual(["instance variable", "mechanics", "Zurich"]);
  });
});
