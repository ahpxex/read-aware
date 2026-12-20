import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as secretStore from "../secret-store";
import { toBase64 } from "../sync-envelope";
import { parseRecoveryKey, recoveryKeyId } from "./recovery-key";
import {
  currentRecoveryKey,
  getRecoveryKitSnapshot,
  markRecoveryKitKept,
  RECOVERY_KIT_KV_KEY,
  subscribeRecoveryKit,
} from "./recovery-kit";
import * as syncStore from "./sync-store";
import type { SyncProfile } from "./sync-store";

const KEY = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
const OTHER_KEY = new Uint8Array(32).fill(42);

const connected: SyncProfile = {
  syncEnabled: true,
  remoteAccountId: "acct_1",
  encryptionKeyRef: "sync.master-key",
  lastPushAt: null,
  lastPullAt: null,
};

// The browser build's KV backing, in memory.
const storage = new Map<string, string>();
const hadLocalStorage = "localStorage" in globalThis;
let profile: SyncProfile | null = null;
let masterKey = "";
const spies: { mockRestore(): void }[] = [];

beforeAll(() => {
  if (!hadLocalStorage)
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => void storage.set(key, value),
        removeItem: (key: string) => void storage.delete(key),
      },
    });
  spies.push(
    spyOn(syncStore, "getSyncProfileSnapshot").mockImplementation(() => profile),
    spyOn(syncStore, "subscribeSyncProfile").mockImplementation(() => () => {}),
    spyOn(secretStore, "getDurableSecret").mockImplementation((key) => (key === "sync.master-key" ? masterKey : "")),
  );
});
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  if (!hadLocalStorage) Reflect.deleteProperty(globalThis, "localStorage");
});
beforeEach(() => {
  storage.clear();
  localStorage.removeItem(RECOVERY_KIT_KV_KEY);
  profile = connected;
  masterKey = toBase64(KEY);
});

describe("recovery kit state", () => {
  test("there is nothing to keep while sync is off on this device", () => {
    profile = { ...connected, syncEnabled: false, remoteAccountId: null, encryptionKeyRef: null };
    expect(getRecoveryKitSnapshot()).toEqual({ available: false, kept: null });
    expect(currentRecoveryKey()).toBeNull();
    profile = connected;
    masterKey = "";
    expect(getRecoveryKitSnapshot()).toEqual({ available: false, kept: null });
  });

  test("the recovery key is the connected account's master key", () => {
    const key = currentRecoveryKey();
    expect(key).not.toBeNull();
    expect(parseRecoveryKey(key!)).toEqual(KEY);
  });

  test("a connected account's kit is not kept until the reader keeps it", async () => {
    expect(getRecoveryKitSnapshot()).toEqual({ available: true, kept: null });
    const seen: string[] = [];
    const stop = subscribeRecoveryKit(() => seen.push("changed"));
    await markRecoveryKitKept("file", new Date("2026-12-20T09:30:00.000Z"));
    stop();
    expect(seen.length).toBeGreaterThan(0);
    expect(getRecoveryKitSnapshot()).toEqual({
      available: true,
      kept: { at: "2026-12-20T09:30:00.000Z", via: "file" },
    });
    // The record names the key by its one-way id, never the key itself.
    const stored = localStorage.getItem(RECOVERY_KIT_KV_KEY)!;
    expect(JSON.parse(stored)).toEqual({ keyId: recoveryKeyId(KEY), keptAt: "2026-12-20T09:30:00.000Z", via: "file" });
    expect(stored).not.toContain(toBase64(KEY));
    expect(stored).not.toContain(currentRecoveryKey()!.replaceAll("-", ""));
  });

  test("a kit kept for another key — the library's previous account — does not count", async () => {
    masterKey = toBase64(OTHER_KEY);
    await markRecoveryKitKept("copy");
    expect(getRecoveryKitSnapshot().kept?.via).toBe("copy");
    masterKey = toBase64(KEY);
    expect(getRecoveryKitSnapshot()).toEqual({ available: true, kept: null });
  });

  test("an unreadable record asks again", () => {
    localStorage.setItem(RECOVERY_KIT_KV_KEY, "{not json");
    expect(getRecoveryKitSnapshot()).toEqual({ available: true, kept: null });
    localStorage.setItem(RECOVERY_KIT_KV_KEY, JSON.stringify({ keyId: recoveryKeyId(KEY), keptAt: 1, via: "file" }));
    expect(getRecoveryKitSnapshot()).toEqual({ available: true, kept: null });
  });

  test("the snapshot is stable while nothing changes", async () => {
    await markRecoveryKitKept("file");
    expect(getRecoveryKitSnapshot()).toBe(getRecoveryKitSnapshot());
  });

  test("keeping a kit with no account key on the device is refused", async () => {
    masterKey = "";
    await expect(markRecoveryKitKept("file")).rejects.toThrow(/no connected account key/);
  });
});
