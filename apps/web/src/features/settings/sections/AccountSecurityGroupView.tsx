/**
 * The Account page's security group, as pure presentation: end-to-end
 * encryption is on, the recovery kit (kept or not — keeping it is the one
 * action here that matters, so an unkept kit gets the primary button), and
 * the recovery key itself, shown only when the reader asks.
 *
 * The container is `AccountSecurityGroup`; the state comes from the device's
 * secret store and a roaming record, which Storybook cannot reach.
 */
import { Button, SettingsGroup, SettingsRow } from "@read-aware/ui";
import { formatDate, useTranslation } from "@/i18n";
import type { RecoveryKitKeptVia } from "@/platform/sync/recovery-kit";

export type AccountSecurityGroupViewProps = {
  /** When and how the kit for the account's key was kept, on any device; null when never. */
  kept: { at: string; via: RecoveryKitKeptVia } | null;
  /** The save panel is open or the file is being written. */
  saving: boolean;
  /** The recovery key while the reader asked to see it; null while hidden. */
  revealedKey: string | null;
  onSave: () => void;
  onCopy: () => void;
  onReveal: () => void;
  onHide: () => void;
};

export function AccountSecurityGroupView({
  kept,
  saving,
  revealedKey,
  onSave,
  onCopy,
  onReveal,
  onHide,
}: AccountSecurityGroupViewProps) {
  const { t } = useTranslation("settings");
  const keptDate = kept ? formatDate(new Date(kept.at), { dateStyle: "medium" }) : null;

  return (
    <SettingsGroup title={t("accountSecurity.title")}>
      <SettingsRow
        title={t("accountSecurity.encryption.title")}
        hint={t("accountSecurity.encryption.means")}
        control={<span className="font-sans text-label text-fg-muted">{t("accountSecurity.encryption.on")}</span>}
      />
      <SettingsRow
        title={t("accountSecurity.kit.title")}
        description={
          kept
            ? t(kept.via === "file" ? "accountSecurity.kit.keptFile" : "accountSecurity.kit.keptCopy", {
                date: keptDate,
              })
            : t("accountSecurity.kit.notKept")
        }
        control={
          <Button size="xs" variant={kept ? "outline" : "solid"} disabled={saving} onClick={onSave}>
            {kept ? t("accountSecurity.kit.saveAgain") : t("accountSecurity.kit.save")}
          </Button>
        }
      />
      <SettingsRow
        title={t("accountSecurity.key.title")}
        description={
          revealedKey ? (
            <span className="block select-all break-all font-mono text-fg">{revealedKey}</span>
          ) : (
            t("accountSecurity.key.hidden")
          )
        }
        control={
          revealedKey ? (
            <div className="flex items-center gap-2">
              <Button size="xs" variant="outline" onClick={onCopy}>
                {t("accountSecurity.key.copy")}
              </Button>
              <Button size="xs" variant="outline" onClick={onHide}>
                {t("accountSecurity.key.hide")}
              </Button>
            </div>
          ) : (
            <Button size="xs" variant="outline" onClick={onReveal}>
              {t("accountSecurity.key.show")}
            </Button>
          )
        }
      />
    </SettingsGroup>
  );
}
