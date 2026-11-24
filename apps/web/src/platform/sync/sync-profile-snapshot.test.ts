import { afterAll, beforeAll, expect, test } from "bun:test";
import type { SyncProfile } from "./sync-store";

// The Tauri IPC boundary: the profile lives in the shell's database.
let stored: SyncProfile = {
  syncEnabled: false,
  remoteAccountId: null,
  encryptionKeyRef: null,
  lastPushAt: null,
  lastPullAt: null,
};
let reads = 0;
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
beforeAll(() => {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        invoke: async (command: string, args: { profile?: SyncProfile }) => {
          if (command === "sync_profile_get") {
            reads++;
            return { ...stored };
          }
          if (command === "sync_profile_set") {
            stored = { ...args.profile! };
            return null;
          }
          throw new Error(`unexpected command ${command}`);
        },
      },
    },
  });
});
afterAll(() => {
  if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

test("every view of the sync profile sees one snapshot, updated by the write that changes it", async () => {
  const store = await import("./sync-store");
  const notified = [0, 0, 0];
  const views = notified.map((_, index) => store.subscribeSyncProfile(() => notified[index]!++));
  await new Promise((resolve) => setTimeout(resolve, 0));
  // Only the first watcher has it read.
  expect(reads).toBe(1);
  expect(store.getSyncProfileSnapshot()?.syncEnabled).toBe(false);

  // A connect persists through setSyncProfile: every view hears of it at once.
  const before = [...notified];
  await store.setSyncProfile({ ...stored, syncEnabled: true, remoteAccountId: "account-1" });
  expect(store.getSyncProfileSnapshot()?.remoteAccountId).toBe("account-1");
  expect(notified.map((count, index) => count - before[index]!)).toEqual([1, 1, 1]);

  // A read that finds nothing new tells nobody.
  const settled = [...notified];
  await store.getSyncProfile();
  expect(notified).toEqual(settled);

  for (const unsubscribe of views) unsubscribe();
});
