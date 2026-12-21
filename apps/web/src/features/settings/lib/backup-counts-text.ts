/**
 * The full-backup restore's counts, phrased: each count takes its own plural
 * form ("1 file", "3 history entries"), so a sentence that holds several is
 * built from counted phrases rather than one string with bare numbers.
 */
import type { TFunction } from "i18next";

type T = TFunction<"settings">;

/** What restoring the backup would add to this library. */
export function backupAddsText(
  t: T,
  adds: { entries: number; files: number; plugins: number; credentials: number },
): string {
  return t("dataSync.importDialog.summary", {
    entries: t("dataSync.counts.historyEntries", { count: adds.entries }),
    files: t("dataSync.counts.files", { count: adds.files }),
    plugins: t("dataSync.counts.plugins", { count: adds.plugins }),
    credentials: t("dataSync.counts.credentials", { count: adds.credentials }),
  });
}

/** What the restore merged into this library. */
export function backupMergedText(
  t: T,
  merged: { entries: number; files: number; namespaces: number; credentials: number },
): string {
  return t("dataSync.importDialog.success", {
    entries: t("dataSync.counts.historyEntries", { count: merged.entries }),
    files: t("dataSync.counts.files", { count: merged.files }),
    namespaces: t("dataSync.counts.pluginNamespaces", { count: merged.namespaces }),
    credentials: t("dataSync.counts.credentials", { count: merged.credentials }),
  });
}
