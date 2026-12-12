import { expect, test } from "bun:test";
import { AppError } from "@read-aware/core";
import { describeError } from "./describe-error";
import { initI18n } from "./index";

test("book export errors have localized copy, and only a busy export invites a retry", async () => {
  await initI18n("en");
  for (const [code, retryable] of [
    ["library/invalid-export", false],
    ["library/export-busy", true],
  ] as const) {
    const result = describeError(new AppError(code, "PRIVATE_EXPORT_ERROR"));
    expect(result.body).not.toContain("PRIVATE_EXPORT_ERROR");
    expect(result.body).toBeTruthy();
    expect(result.retryable).toBe(retryable);
  }
  for (const locale of ["en", "zh-Hans", "zh-Hant", "ja", "ru", "fr", "de", "es"]) {
    const common = await Bun.file(new URL(`./locales/${locale}/common.json`, import.meta.url)).json();
    const ai = await Bun.file(new URL(`./locales/${locale}/ai.json`, import.meta.url)).json();
    expect(common.errors.bookExportInvalid, locale).toBeTruthy();
    expect(common.errors.bookExportBusy, locale).toBeTruthy();
    expect(ai.chat.tools.export_book_files, locale).toBeTruthy();
  }
});
