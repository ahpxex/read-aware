import { describe, expect, test } from "bun:test";
import { RelayError } from "./relay-client";
import type { SyncRelayApi } from "./sync-engine";
import { type RealRelay, realRelay } from "@tests/helpers/sync-relay";
import { engineFor, fakeDevice, plain, testMasterKey } from "./sync-test-kit";
import { sealEvent } from "../sync-envelope";

/** A device that imported `key`, uploaded it, and confirmed its events. */
/** The keys the relay's deletion feed announces, in feed order. */
async function announced(relay: RealRelay): Promise<string[]> {
  return (await relay.blobDeletionsAfter(0, 500)).keys;
}

async function deviceHolding(relay: RealRelay, key: string, deviceId: string) {
  const device = fakeDevice();
  device.controls.deviceId = deviceId;
  device.putLocalBlob(key, new Uint8Array(40));
  device.reference(key);
  device.commitLocal(plain(`import-${deviceId}`, 1_000, deviceId, "导入"));
  const engine = engineFor(device, relay);
  await engine.syncOnce();
  return { device, engine };
}

describe("relay space is reclaimed once nothing references a blob", () => {
  test("a book removed on this device has its file deleted from the relay", async () => {
    const relay = await realRelay();
    const { device, engine } = await deviceHolding(relay, "bookfile:b1", "device-a");
    expect(relay.shelf.has("bookfile:b1")).toBe(true);

    // The removal commits and the native release drops the file here.
    device.releaseBlob("bookfile:b1");
    device.commitLocal(plain("remove-b1", 2_000, "device-a", "移除"));
    // The cycle that pushes the removal does not delete: the cursor lags our
    // own append, so the mailbox holds an event this view has not pulled.
    expect((await engine.syncOnce()).pushed).toBe(1);
    expect(relay.shelf.has("bookfile:b1")).toBe(true);
    // The next cycle pulls it back and deletes the file.
    await engine.syncOnce();
    expect(relay.shelf.has("bookfile:b1")).toBe(false);
    expect(device.releasedKeys.size).toBe(0);
    expect(await announced(relay)).toEqual(["bookfile:b1"]);
  });

  test("freed room lets a quota-refused upload through on a later cycle", async () => {
    // Room for one sealed 40-byte file (81 bytes), not two.
    const relay = await realRelay({ config: { maxAccountBlobBytes: 100 } });
    const device = fakeDevice();
    device.putLocalBlob("bookfile:old", new Uint8Array(40));
    device.reference("bookfile:old");
    const engine = engineFor(device, relay);
    await engine.syncOnce();
    device.putLocalBlob("bookfile:new", new Uint8Array(40));
    device.reference("bookfile:new");
    expect(await engine.syncOnce()).toMatchObject({ uploadErrorCode: "sync/quota" });
    expect(device.blobStates.get("bookfile:new")).toBe("rejected: sync/quota");

    // Removing the old book is what makes room — once its file leaves the relay.
    device.releaseBlob("bookfile:old");
    await engine.syncOnce();
    expect(relay.shelf.has("bookfile:old")).toBe(false);
    await engine.syncOnce();
    expect(device.blobStates.get("bookfile:new")).toBe("synced");
    expect(relay.shelf.has("bookfile:new")).toBe(true);
  });

  test("a key the projections name again is never deleted, and leaves the queue", async () => {
    const relay = await realRelay();
    const { device, engine } = await deviceHolding(relay, "userfont:abc", "device-a");
    device.releaseBlob("userfont:abc");
    // A pulled re-import names the same content-addressed key again.
    device.reference("userfont:abc");
    await engine.syncOnce();
    expect(relay.shelf.has("userfont:abc")).toBe(true);
    expect(device.releasedKeys.size).toBe(0);
    expect(await announced(relay)).toEqual([]);
  });

  test("an event another device pushed after our pull stops the delete until we have seen it", async () => {
    const relay = await realRelay();
    const { device } = await deviceHolding(relay, "userfont:abc", "device-a");
    device.releaseBlob("userfont:abc");
    let raced = false;
    const racing: SyncRelayApi = {
      ...relay,
      async deleteBlob(key, options) {
        if (!raced) {
          raced = true;
          // Device B re-imports the same font between our pull and our delete.
          await relay.pushEvents([sealEvent(testMasterKey, plain("reimport", 3_000, "device-b", "字体"))]);
        }
        await relay.deleteBlob?.(key, options);
      },
    };
    const engine = engineFor(device, racing);
    await engine.syncOnce();
    // Refused as stale: the blob stays and the intent waits for the next pull.
    expect(raced).toBe(true);
    expect(relay.shelf.has("userfont:abc")).toBe(true);
    expect(device.releasedKeys.has("userfont:abc")).toBe(true);
    // Having pulled B's re-import, the projections name the key again.
    device.reference("userfont:abc");
    await engine.syncOnce();
    expect(relay.shelf.has("userfont:abc")).toBe(true);
    expect(device.releasedKeys.size).toBe(0);
  });

  test("a device that still uses a deleted key uploads it again", async () => {
    const relay = await realRelay();
    const a = await deviceHolding(relay, "userfont:abc", "device-a");
    // Device B holds the same font, confirmed on the relay, and keeps using it
    // (it re-imported the font before A's removal reached it).
    const b = fakeDevice();
    b.controls.deviceId = "device-b";
    b.putLocalBlob("userfont:abc", new Uint8Array(40));
    b.reference("userfont:abc");
    const bEngine = engineFor(b, relay);
    await bEngine.syncOnce();
    expect(b.blobStates.get("userfont:abc")).toBe("synced");

    a.device.releaseBlob("userfont:abc");
    await a.engine.syncOnce();
    expect(relay.shelf.has("userfont:abc")).toBe(false);

    // B reads the deletion feed: the key is still named here, so B asks the
    // relay again and puts the bytes back.
    await bEngine.syncOnce();
    expect(b.unverifiedBlobs.has("userfont:abc")).toBe(true);
    await bEngine.syncOnce();
    expect(b.blobStates.get("userfont:abc")).toBe("synced");
    expect(relay.shelf.has("userfont:abc")).toBe(true);
    expect(b.blobDeletionsCursorValue()).toBe((await relay.blobDeletionsAfter(0, 500)).next);
  });

  test("a device that no longer uses a deleted key forgets the relay copy without uploading", async () => {
    const relay = await realRelay();
    const a = await deviceHolding(relay, "bookfile:b1", "device-a");
    const b = fakeDevice();
    b.controls.deviceId = "device-b";
    b.putLocalBlob("bookfile:b1", new Uint8Array(40));
    const bEngine = engineFor(b, relay);
    await bEngine.syncOnce();
    a.device.releaseBlob("bookfile:b1");
    await a.engine.syncOnce();
    expect(relay.shelf.has("bookfile:b1")).toBe(false);
    // B applied the removal but has not released its own copy yet.
    await bEngine.syncOnce();
    await bEngine.syncOnce();
    expect(b.unverifiedBlobs.has("bookfile:b1")).toBe(false);
    expect(b.blobStates.has("bookfile:b1")).toBe(false);
    expect(relay.shelf.has("bookfile:b1")).toBe(false);
  });

  test("a device the capped feed pruned past asks again about every blob it believes held", async () => {
    const relay = await realRelay();
    // A feed that keeps one row: the next deletion prunes the one before.
    relay.harness.capBlobDeletions(1);
    const a = await deviceHolding(relay, "userfont:abc", "device-a");
    const b = fakeDevice();
    b.controls.deviceId = "device-b";
    b.putLocalBlob("userfont:abc", new Uint8Array(40));
    b.reference("userfont:abc");
    const bEngine = engineFor(b, relay);
    await bEngine.syncOnce();
    a.device.releaseBlob("userfont:abc");
    await a.engine.syncOnce();
    // The deletion's row is gone from the feed before B reads it: A removes
    // another file, and the capped feed drops the older row.
    a.device.putLocalBlob("bookfile:other", new Uint8Array(40));
    a.device.reference("bookfile:other");
    await a.engine.syncOnce();
    a.device.releaseBlob("bookfile:other");
    await a.engine.syncOnce();
    const feed = await relay.blobDeletionsAfter(0, 500);
    expect(feed.keys).toEqual(["bookfile:other"]);
    expect(feed.prunedThrough).toBeGreaterThan(0);
    await bEngine.syncOnce();
    expect(b.unverifiedBlobs.has("userfont:abc")).toBe(true);
    expect(b.blobDeletionsCursorValue()).toBe(feed.next);
    await bEngine.syncOnce();
    expect(relay.shelf.has("userfont:abc")).toBe(true);
  });

  test("nothing is deleted while this device has events to push or a log to backfill", async () => {
    const relay = await realRelay();
    const { device, engine } = await deviceHolding(relay, "bookfile:b1", "device-a");
    device.releaseBlob("bookfile:b1");
    // An event the relay refuses stays in the outbox: the removal is not out yet.
    device.commitLocal(plain("remove-b1", 2_000, "device-a", "移除"));
    const blocked: SyncRelayApi = {
      ...relay,
      async pushEvents() {
        return {};
      },
    };
    await engineFor(device, blocked).syncOnce();
    expect(relay.shelf.has("bookfile:b1")).toBe(true);
    // Pushed: the next pull-only cycle reclaims.
    await engine.syncOnce();
    await engine.syncOnce();
    expect(relay.shelf.has("bookfile:b1")).toBe(false);
  });

  test("a relay without the deletion feed is never asked to delete", async () => {
    const relay = await realRelay();
    const { device } = await deviceHolding(relay, "bookfile:b1", "device-a");
    device.releaseBlob("bookfile:b1");
    const older: SyncRelayApi = {
      ...relay,
      async blobDeletionsAfter() {
        throw Object.assign(new Error("relay 404: no such route"), { status: 404 });
      },
    };
    const outcome = await engineFor(device, older).syncOnce();
    expect(outcome.pushed).toBe(0);
    expect(relay.shelf.has("bookfile:b1")).toBe(true);
    expect(device.releasedKeys.has("bookfile:b1")).toBe(true);
  });

  test("a failed delete leaves the intent queued and does not fail the cycle", async () => {
    const relay = await realRelay();
    const { device } = await deviceHolding(relay, "bookfile:b1", "device-a");
    device.releaseBlob("bookfile:b1");
    const flaky: SyncRelayApi = {
      ...relay,
      async deleteBlob() {
        throw new RelayError(503, "unavailable");
      },
    };
    await engineFor(device, flaky).syncOnce();
    expect(device.releasedKeys.has("bookfile:b1")).toBe(true);
    await engineFor(device, relay).syncOnce();
    expect(relay.shelf.has("bookfile:b1")).toBe(false);
    expect(device.releasedKeys.size).toBe(0);
  });
});
