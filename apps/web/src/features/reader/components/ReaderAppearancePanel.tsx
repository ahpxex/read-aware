import { SettingsRow, Toggle } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { AppearanceTabs } from "@/features/settings";
import { useReaderAppearance } from "../hooks/useReaderAppearance";
import { FixedLayoutAppearance } from "./FixedLayoutAppearance";

type ReaderAppearancePanelProps = {
  bookId: string;
  /** The open book's pages are pictures of pages the publisher already set: PDF, comic, pre-paginated EPUB. */
  fixedLayout?: boolean;
};

/**
 * The appearance of an open book, and whether it is this book's alone: the
 * content of the desktop's popover, of the dialog a shortcut opens and of the
 * phone's drawer.
 */
export function ReaderAppearancePanel({ bookId, fixedLayout = false }: ReaderAppearancePanelProps) {
  const { t } = useTranslation("reader");
  const { language, scope, prefs, setScope, updatePrefs } = useReaderAppearance(bookId);
  const bookOnly = (
    <SettingsRow
      borderless
      className="mt-3 pb-0"
      title={t("scopeBookOnly")}
      description={scope === "book" ? t("scopeHintBook") : undefined}
      control={
        <Toggle
          aria-label={t("scopeBookOnly")}
          checked={scope === "book"}
          onChange={(only) => setScope(only ? "book" : "global")}
        />
      }
    />
  );
  if (fixedLayout)
    return (
      <>
        <FixedLayoutAppearance bookId={bookId} prefs={prefs} onChange={updatePrefs} />
        {bookOnly}
      </>
    );
  return (
    <AppearanceTabs
      fontPicker="page"
      prefs={prefs}
      onChange={updatePrefs}
      language={language}
      advancedFooter={bookOnly}
    />
  );
}
