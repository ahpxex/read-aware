import { expect, test } from "bun:test";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildSyncTools } from "./sync-tools";

test("sync runs only once approved, and the remote quota is read only when asked for", async () => {
  const { deps, stores } = createInMemoryDeps();
  const snapshot = await deps.sync.snapshot();
  deps.sync.snapshot = async () => ({ ...snapshot, connected: true, state: "idle" });
  let syncs = 0,
    reads = 0;
  deps.sync.requestSync = async () => {
    syncs++;
    return { status: "already-running", snapshot: await deps.sync.snapshot() };
  };
  deps.sync.account = async () => {
    reads++;
    return null;
  };
  const [read, sync] = buildSyncTools({ kind: "book", bookId: "b1" }, deps);
  await read.execute("status", {});
  expect(reads).toBe(0);
  await read.execute("account", { includeAccount: true });
  expect(reads).toBe(1);
  expect(stores.interactions).toHaveLength(0);
  expect(JSON.stringify(await sync.execute("now", {}))).toContain("already-running");
  expect(stores.interactions[0]).toMatchObject({ action: "sync-now" });
  expect(syncs).toBe(1);
  deps.interactions.request = async () => ({ optionId: "decline" });
  expect(JSON.stringify(await sync.execute("decline", {}))).toContain('\\"requested\\":false');
  expect(syncs).toBe(1);
  await expect(sync.execute("cancel", {}, AbortSignal.abort(Error("cancelled")))).rejects.toThrow("cancelled");
});

test("where sync is not set up, no card asks the reader to approve it", async () => {
  const { deps, stores } = createInMemoryDeps();
  const [, sync] = buildSyncTools({ kind: "book", bookId: "b1" }, deps);
  await expect(sync.execute("now", {})).rejects.toThrow("Sync is not set up");
  expect(stores.interactions).toHaveLength(0);
});
