import { expect, test } from "bun:test";
import { initI18n } from "../../../i18n";
import { RelayError } from "../../../platform/sync/relay-client";
import { describeSyncNowFailure } from "./sync-failure-copy";

test("a failed manual sync names the classified cause and falls back only for unclassifiable failures", async () => {
  await initI18n("en");
  const fallback = "FALLBACK";
  // Offline / DNS / TLS: fetch() rejects with TypeError.
  expect(describeSyncNowFailure(new TypeError("Load failed"), "relay", fallback)).toBe(
    "Can't reach the sync server. It will retry automatically.",
  );
  expect(describeSyncNowFailure(new RelayError(503, "down"), "relay", fallback)).toContain("temporarily unavailable");
  expect(describeSyncNowFailure(new RelayError(401, "expired"), "relay", fallback)).toContain("Sign in again");
  expect(describeSyncNowFailure(new RelayError(429, "slow down"), "relay", fallback)).toContain("rate-limited");
  // Unclassifiable: other 4xx and plain errors keep the caller's copy, never raw text.
  expect(describeSyncNowFailure(new RelayError(418, "PRIVATE"), "relay", fallback)).toBe(fallback);
  expect(describeSyncNowFailure(new Error("PRIVATE"), "relay", fallback)).toBe(fallback);
});

test("a failed manual sync through a plugin transport asks for the next Sync now and points at the plugin's settings", async () => {
  await initI18n("en");
  const fallback = "FALLBACK";
  expect(describeSyncNowFailure(new TypeError("Load failed"), "transport", fallback)).toBe(
    "Can't reach the sync server. Check the connection, then press Sync now.",
  );
  expect(describeSyncNowFailure(new RelayError(503, "down"), "transport", fallback)).toBe(
    "The sync server is temporarily unavailable. Press Sync now to try again.",
  );
  expect(describeSyncNowFailure(new RelayError(401, "rejected"), "transport", fallback)).toBe(
    "The sync server didn't accept the username or password. Check them in the plugin's settings.",
  );
  expect(describeSyncNowFailure(new Error("PRIVATE"), "transport", fallback)).toBe(fallback);
});
