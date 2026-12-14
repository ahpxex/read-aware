import { expect, test } from "bun:test";
import { initI18n } from "../../../i18n";
import { RelayError } from "../../../platform/sync/relay-client";
import { describeSyncNowFailure } from "./sync-failure-copy";

test("a failed manual sync names the classified cause and falls back only for unclassifiable failures", async () => {
  await initI18n("en");
  const fallback = "FALLBACK";
  // Offline / DNS / TLS: fetch() rejects with TypeError.
  expect(describeSyncNowFailure(new TypeError("Load failed"), fallback)).toBe(
    "Can't reach the sync server. It will retry automatically.",
  );
  expect(describeSyncNowFailure(new RelayError(503, "down"), fallback)).toContain("temporarily unavailable");
  expect(describeSyncNowFailure(new RelayError(401, "expired"), fallback)).toContain("Sign in again");
  expect(describeSyncNowFailure(new RelayError(429, "slow down"), fallback)).toContain("rate-limited");
  // Unclassifiable: other 4xx and plain errors keep the caller's copy, never raw text.
  expect(describeSyncNowFailure(new RelayError(418, "PRIVATE"), fallback)).toBe(fallback);
  expect(describeSyncNowFailure(new Error("PRIVATE"), fallback)).toBe(fallback);
});
