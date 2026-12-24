import { expect, test } from "bun:test";
import { AppError, ERR_SYNC_RATE_LIMITED, ERR_SYNC_SERVER, ERR_SYNC_UNAUTHORIZED } from "@read-aware/core";
import { initI18n } from "@/i18n";
import { RelayError } from "@/platform/sync/relay-client";
import { describeSyncNowFailure, describeTransportCheckFailure } from "./sync-failure-copy";

test("a failed manual sync names the classified cause and falls back only for unclassifiable failures", async () => {
  await initI18n("en");
  const fallback = "FALLBACK";
  // Offline / DNS / TLS: fetch() rejects with TypeError.
  expect(describeSyncNowFailure(new TypeError("Load failed"), "relay", fallback)).toBe(
    "Can't reach the sync server. It will retry automatically.",
  );
  expect(describeSyncNowFailure(new RelayError(503, "down"), "relay", fallback)).toContain("temporarily unavailable");
  expect(describeSyncNowFailure(new RelayError(401, "expired"), "relay", fallback)).toContain("Sign in again");
  expect(describeSyncNowFailure(new RelayError(429, "slow down"), "relay", fallback)).toContain("too many requests");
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

test("a plugin transport's failed check or connect says to try again, not to press a Sync now the dialog lacks", async () => {
  await initI18n("en");
  const fallback = "FALLBACK";
  expect(describeTransportCheckFailure(new TypeError("Load failed"), fallback)).toEqual({
    body: "Can't reach the sync server. Check the connection, then try again.",
    retryable: true,
  });
  expect(describeTransportCheckFailure(new AppError(ERR_SYNC_SERVER, "503"), fallback)).toEqual({
    body: "The sync server is temporarily unavailable. Try again in a moment.",
    retryable: true,
  });
  expect(describeTransportCheckFailure(new AppError(ERR_SYNC_RATE_LIMITED, "429"), fallback)).toEqual({
    body: "The sync server is limiting requests. Wait a moment, then try again.",
    retryable: true,
  });
  // Refused credentials keep the copy that names their fix; trying again does not help.
  expect(describeTransportCheckFailure(new AppError(ERR_SYNC_UNAUTHORIZED, "401"), fallback)).toEqual({
    body: "The sync server didn't accept the username or password. Check them in the plugin's settings.",
    retryable: false,
    action: "open-transport-settings",
  });
  expect(describeTransportCheckFailure(new Error("PRIVATE"), fallback).body).toBe(fallback);
});
