import { useAtomValue } from "jotai";
import { SettingsRow, Toggle } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { headerFooterSettingsAtom } from "@/state/ui";
import type { ReaderSettingsPreferences, ReadingMode } from "../lib/reader-settings";

type ScrollHeaderFooterRowProps = {
  prefs: ReaderSettingsPreferences;
  /** The mode chosen beside this row: only a scrolled book has the choice. */
  readingMode: ReadingMode;
  onChange: (next: ReaderSettingsPreferences) => void;
};

/** Whether there is a header or footer to show in this mode, and so a choice to offer. */
export function useScrollHeaderFooterOffered(readingMode: ReadingMode): boolean {
  const { enabled } = useAtomValue(headerFooterSettingsAtom);
  return enabled && readingMode === "scroll";
}

/** Shows the header and footer in scrolled books too; stands under the reading mode it belongs to. */
export function ScrollHeaderFooterRow({ prefs, readingMode, onChange }: ScrollHeaderFooterRowProps) {
  const { t } = useTranslation("reader");
  if (!useScrollHeaderFooterOffered(readingMode)) return null;
  return (
    <SettingsRow
      borderless
      className="py-0"
      title={t("scrollHeaderFooter")}
      description={t("scrollHeaderFooterHint")}
      control={
        <Toggle
          aria-label={t("scrollHeaderFooter")}
          checked={prefs.scrollHeaderFooter}
          onChange={(scrollHeaderFooter) => onChange({ ...prefs, scrollHeaderFooter })}
        />
      }
    />
  );
}
