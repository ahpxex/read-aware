import { expect, test } from "bun:test";
import {
  AppError,
  ERR_BACKUP_BUSY,
  ERR_BACKUP_INCOMPLETE,
  ERR_BACKUP_CHANGED,
  ERR_BACKUP_CANCELLED,
  ERR_BACKUP_INVALID_ARCHIVE,
  ERR_BACKUP_UNLOCK_FAILED,
  ERR_BACKUP_PASSWORD_POLICY,
  ERR_BACKUP_LEGACY_FORMAT,
} from "@read-aware/core";
import { describeError } from "./describe-error";
import { initI18n, setLocale } from "./index";
import { LOCALES } from "./config";

test("backup failures have localized reasons and honest retry semantics without raw details", async () => {
  const cases = [
    [ERR_BACKUP_BUSY, "backupBusy", true],
    [ERR_BACKUP_INCOMPLETE, "backupIncomplete", false],
    [ERR_BACKUP_CHANGED, "backupChanged", true],
    [ERR_BACKUP_CANCELLED, "backupCancelled", false],
    [ERR_BACKUP_INVALID_ARCHIVE, "backupInvalidArchive", false],
    [ERR_BACKUP_UNLOCK_FAILED, "backupUnlockFailed", false],
    [ERR_BACKUP_PASSWORD_POLICY, "backupPasswordPolicy", false],
    [ERR_BACKUP_LEGACY_FORMAT, "backupLegacyFormat", false],
  ] as const;
  await initI18n("en");
  // The i18n instance is process-wide: restore the default locale for the suites that follow.
  try {
    for (const locale of LOCALES) {
      await setLocale(locale);
      const catalog = await Bun.file(new URL(`./locales/${locale}/common.json`, import.meta.url)).json();
      for (const [code, key, retryable] of cases) {
        const error = describeError(new AppError(code, "PRIVATE BACKUP PATH OR CREDENTIAL"));
        expect(error.body).toBe(catalog.errors[key]);
        expect(error.retryable).toBe(retryable);
        expect(error.body).not.toContain("PRIVATE");
      }
    }
  } finally {
    await setLocale("en");
  }
});
