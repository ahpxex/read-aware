import { useMemo } from "react";
import { CloudArrowDown, Plus, Trash } from "@phosphor-icons/react";
import { Button, Caption, IconButton, InlineError, SearchSelect, SettingsRow, Spinner } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import { FONT_DOWNLOAD_LABEL, fontMeta } from "../lib/font-meta";
import { useFontChoices, type FontChoicesOptions } from "../hooks/useFontChoices";
import { useUserFontManager } from "../hooks/useUserFontManager";
import { UserFontRemoveDialog } from "./UserFontRemoveDialog";

type FontFieldProps = FontChoicesOptions & {
  /** `row` is one line of a settings list: the label leading, the font at the trailing edge. */
  layout?: "stacked" | "row";
};

/**
 * Body-font picker as a searchable dropdown — one list in three sections (see
 * useFontChoices): curated and plugin fonts, then the user's imported font
 * files (each carrying its file facts and a removal button), then the fonts
 * installed on this device. The popup's pinned footer row is the import
 * action, so everything the user can do with a font lives in the one
 * control. Shared by the Reading panel, the in-reader popover, and the
 * content typography controls.
 */
export function FontField({ layout = "stacked", ...options }: FontFieldProps) {
  const { t } = useTranslation("settings");
  const fonts = useFontChoices(options);
  const manager = useUserFontManager();
  const { userFontDownload } = fonts;

  const selectOptions = useMemo(
    () => [
      ...fonts.curatedOptions,
      ...fonts.importedOptions.map((option) => {
        const download = userFontDownload(option.font);
        return {
          value: option.value,
          label: option.label,
          group: t("font.imported"),
          accessory: (close: () => void) => (
            <span className="flex shrink-0 items-center gap-2 text-fg-subtle">
              {!option.font.bytesLocal && <CloudArrowDown size={14} aria-hidden="true" />}
              <span className="text-eyebrow">
                {fontMeta(option.font, download === "here" ? null : t(FONT_DOWNLOAD_LABEL[download]))}
              </span>
              <IconButton
                size="sm"
                icon={<Trash size={13} />}
                label={t("font.remove")}
                onClick={(event) => {
                  event.stopPropagation();
                  // The list lies above dialogs, and would cover the question.
                  close();
                  manager.askRemoval(option.font);
                }}
              />
            </span>
          ),
        };
      }),
      ...fonts.installedOptions.map((option) => ({ ...option, group: t("font.installed") })),
    ],
    [fonts.curatedOptions, fonts.importedOptions, fonts.installedOptions, userFontDownload, manager, t],
  );

  const row = layout === "row";
  const select = (
    <SearchSelect
      variant={row ? "row" : "underline"}
      label={t("font.label")}
      value={fonts.selectValue}
      options={selectOptions}
      onChange={fonts.choose}
      matchValue={false}
      searchLabel={t("font.search")}
      emptyText={t("font.noMatch")}
      placeholder={t("font.placeholder")}
      footer={
        manager.canImport
          ? (close) => (
              <>
                {/* oxlint-disable-next-line react/forbid-elements -- an action row inside the listbox popup must render like an option, not like a Button variant */}
                <button
                  type="button"
                  disabled={manager.importing}
                  onClick={() => {
                    close();
                    void manager.importFonts();
                  }}
                  className="flex w-full items-center gap-2 rounded-control px-3 py-2 text-left text-sm text-fg-muted transition-colors hover:bg-fill hover:text-fg"
                >
                  {manager.importing ? <Spinner size="sm" className="h-3.5 w-3.5" /> : <Plus size={15} />}
                  {t("font.import")}
                </button>
              </>
            )
          : undefined
      }
    />
  );
  return (
    <div className="relative">
      {row ? <SettingsRow title={t("font.label")} control={select} /> : select}
      <div className={cn(row && "pb-2 empty:hidden")}>
        <FontChoiceStatus fonts={fonts} />
      </div>
      <UserFontRemoveDialog
        font={manager.pendingRemoval}
        busy={manager.removing}
        onClose={manager.cancelRemoval}
        onConfirm={() => void manager.confirmRemoval()}
      />
    </div>
  );
}

/** The download, imported-font and device-list states under a font picker. */
export function FontChoiceStatus({ fonts }: { fonts: ReturnType<typeof useFontChoices> }) {
  const { t } = useTranslation("settings");
  const {
    systemFailure,
    retrySystemFonts,
    userFontsFailure,
    retryUserFonts,
    fontFace,
    userFontsAwaitSignIn,
    userFontsLocked,
    openAccount,
  } = fonts;
  return (
    <>
      {/* Imported fonts whose file cannot arrive as things stand: say why, and
          where the fix is, rather than leaving them "syncing" for good. */}
      {userFontsAwaitSignIn && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2">
          <Caption className="text-fg-muted">{t("font.signInNote")}</Caption>
          <Button size="sm" variant="link" onClick={openAccount}>
            {t("dataSync.openAccount")}
          </Button>
        </div>
      )}
      {userFontsLocked && <Caption className="mt-1.5 block text-fg-muted">{t("font.lockedNote")}</Caption>}
      {userFontsFailure && (
        <InlineError
          compact
          onRetry={userFontsFailure.retryable ? () => void retryUserFonts() : undefined}
          retryLabel={t("font.retry")}
        >
          {t("font.importedReadFailed")} {userFontsFailure.body}
        </InlineError>
      )}
      {systemFailure && (
        <InlineError
          compact
          onRetry={systemFailure.retryable ? retrySystemFonts : undefined}
          retryLabel={t("font.retry")}
        >
          {systemFailure.body}
        </InlineError>
      )}
      {/* Download feedback for curated fonts — fetched from a CDN on first use,
          which can be slow or unreachable; silence here read as a broken picker. */}
      {fontFace.status === "loading" && (
        <div className="mt-1.5 flex items-center gap-2 text-fg-muted">
          <Spinner size="sm" className="h-3 w-3" />
          <Caption>{t("font.downloading", { percent: Math.round(fontFace.progress * 100) })}</Caption>
        </div>
      )}
      {fontFace.status === "error" && (
        <div className="mt-1.5 flex items-center gap-2">
          <Caption className="text-danger">{t("font.downloadFailed")}</Caption>
          <Button size="sm" variant="link" onClick={fontFace.retry}>
            {t("font.retry")}
          </Button>
        </div>
      )}
    </>
  );
}
