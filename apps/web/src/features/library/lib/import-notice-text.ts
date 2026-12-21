/**
 * The words of an import's completion and failure notices. A single duplicate
 * or failure names its book and more are counted: exactly one has its own
 * message rather than the `one` plural form, which Russian also uses for 21
 * and French for 0.
 */
import type { TFunction } from "i18next";

type T = TFunction<"shelf">;

/** The completion notice of a folder import: what landed, what was already there. */
export function folderImportNoticeText(t: T, imported: number, duplicates: number): string {
  const parts = [
    t("folderImport.imported", { count: imported }),
    ...(duplicates > 0 ? [t("folderImport.duplicates", { count: duplicates })] : []),
    // Grouping by the original folders is the Agent's job, not an import option.
    ...(imported > 0 ? [t("folderImport.agentHint")] : []),
  ];
  return parts.join(" ");
}

/** The completion notice of files that were partly in the library already. */
export function importNoticeText(t: T, imported: number, duplicates: string[]): string {
  const skipped =
    duplicates.length === 1
      ? t("importNotice.duplicateSingle", { title: duplicates[0] })
      : t("importNotice.duplicate", { count: duplicates.length });
  return imported > 0 ? t("importNotice.combined", { skipped, count: imported }) : skipped;
}

/** A batch's failures, reported together; `names` holds at least one. */
export function importFailuresText(t: T, names: string[]): string {
  return names.length === 1
    ? t("importNotice.failedSingle", { title: names[0] })
    : t("importNotice.failed", { count: names.length, title: names[0] });
}
