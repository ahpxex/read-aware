import { expect, test } from "bun:test";
import {
  AppError,
  ERR_SYNC_CHECKPOINT_PRECONDITION,
  ERR_SYNC_FILE_TOO_LARGE,
  ERR_SYNC_MISDIRECTED,
  ERR_SYNC_NETWORK,
  ERR_SYNC_PASSPHRASE,
  ERR_SYNC_QUOTA,
  ERR_SYNC_RATE_LIMITED,
  ERR_SYNC_RECORD_QUOTA,
  ERR_SYNC_SERVER,
  ERR_SYNC_TRANSPORT_MISMATCH,
  ERR_SYNC_UNAUTHORIZED,
} from "@read-aware/core";
import { describeSyncError, describeSyncErrorCode } from "./describe-error";
import { initI18n, setLocale } from "./index";

/**
 * The relay retries on its own and renews its session by signing in again; a
 * plugin transport (WebDAV) syncs only when asked and keeps its credentials in
 * the plugin's settings. Advice that depends on that differs by backend.
 */
const BY_BACKEND = [
  [ERR_SYNC_NETWORK, "syncNetwork", "syncNetworkTransport", true, undefined],
  [ERR_SYNC_SERVER, "syncServer", "syncServerTransport", true, undefined],
  [ERR_SYNC_RATE_LIMITED, "syncRateLimited", "syncRateLimitedTransport", true, undefined],
  [ERR_SYNC_UNAUTHORIZED, "syncUnauthorized", "syncUnauthorizedTransport", false, "open-account"],
  [
    ERR_SYNC_CHECKPOINT_PRECONDITION,
    "syncCheckpointPrecondition",
    "syncCheckpointPreconditionTransport",
    true,
    undefined,
  ],
] as const;

test("sync failures are worded for the backend that failed, in every locale", async () => {
  await initI18n("en");
  // The i18n instance is process-wide: restore the default locale for the suites that follow.
  try {
    for (const locale of ["en", "zh-Hans", "zh-Hant", "ja", "de", "fr", "es", "ru"] as const) {
      await setLocale(locale);
      const catalog = await Bun.file(new URL(`./locales/${locale}/common.json`, import.meta.url)).json();
      for (const [code, relayKey, transportKey, retryable, relayFix] of BY_BACKEND) {
        expect(catalog.errors[transportKey]).toBeString();
        expect(catalog.errors[transportKey]).not.toBe(catalog.errors[relayKey]);
        for (const backend of ["relay", null] as const) {
          expect(describeSyncErrorCode(code, backend)).toEqual({
            body: catalog.errors[relayKey],
            retryable,
            action: relayFix,
          });
        }
        const transport = describeSyncError(new AppError(code, "PRIVATE SERVER URL"), "transport");
        expect(transport.body).toBe(catalog.errors[transportKey]);
        expect(transport.retryable).toBe(retryable);
        expect(transport.body).not.toContain("PRIVATE");
      }
      // A failure whose advice holds for both backends reads the same.
      expect(describeSyncErrorCode(ERR_SYNC_PASSPHRASE, "transport")?.body).toBe(catalog.errors.syncPassphrase);
    }
  } finally {
    await setLocale("en");
  }
});

/**
 * A failure trying again cannot pass names where its fix is: the relay's
 * account and plan are on the Account page; a transport's server, folder,
 * credentials and connection are its plugin's settings, and it has no plan.
 */
test("a failure that trying again can't pass names its fix, for the backend it came from", () => {
  const fix = (code: string, backend: "relay" | "transport") => describeSyncErrorCode(code, backend)?.action;
  for (const code of [ERR_SYNC_QUOTA, ERR_SYNC_RECORD_QUOTA, ERR_SYNC_FILE_TOO_LARGE]) {
    expect(fix(code, "relay")).toBe("see-plan");
    expect(fix(code, "transport")).toBeUndefined();
  }
  expect(fix(ERR_SYNC_PASSPHRASE, "relay")).toBe("open-account");
  expect(fix(ERR_SYNC_UNAUTHORIZED, "relay")).toBe("open-account");
  for (const code of [ERR_SYNC_UNAUTHORIZED, ERR_SYNC_PASSPHRASE, ERR_SYNC_MISDIRECTED, ERR_SYNC_TRANSPORT_MISMATCH])
    expect(fix(code, "transport")).toBe("open-transport-settings");
  // Retrying can pass these: no fix stands in for it.
  for (const code of [ERR_SYNC_NETWORK, ERR_SYNC_SERVER, ERR_SYNC_RATE_LIMITED])
    for (const backend of ["relay", "transport"] as const)
      expect(describeSyncErrorCode(code, backend)?.retryable).toBe(true);
});

test("an unrecognized sync failure gets the caller's fallback, never its raw message", () => {
  const described = describeSyncError(new Error("webdav: PROPFIND https://private.example answered 418"), "transport", {
    fallback: "Could not reach the server.",
  });
  expect(described.body).toBe("Could not reach the server.");
});
