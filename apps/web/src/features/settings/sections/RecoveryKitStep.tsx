/**
 * The last step of connecting the device that just set an account's
 * passphrase: keep the recovery kit now, or later from the Account page.
 * Later devices never see it — the account's kit already exists by then.
 * Pure presentation; the actions are `useRecoveryKit`'s.
 */
import { Button, Caption } from "@read-aware/ui";
import { useTranslation } from "../../../i18n";

type RecoveryKitStepProps = {
  /** The kit for this key was kept (saved or copied) — "Later" becomes "Done". */
  kept: boolean;
  saving: boolean;
  onSave: () => void;
  onCopy: () => void;
  onDone: () => void;
};

export function RecoveryKitStep({ kept, saving, onSave, onCopy, onDone }: RecoveryKitStepProps) {
  const { t } = useTranslation("settings");
  return (
    <div className="mt-4 space-y-4">
      <div className="space-y-2">
        <h3 className="font-serif text-lg leading-display text-fg">{t("recoveryKit.step.title")}</h3>
        <p className="text-sm leading-relaxed text-fg-muted">{t("recoveryKit.step.body")}</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <Button disabled={saving} onClick={onSave}>
          {t("recoveryKit.step.save")}
        </Button>
        <Button variant="outline" onClick={onCopy}>
          {t("recoveryKit.step.copy")}
        </Button>
      </div>
      <div className="flex items-center justify-between gap-3">
        <Caption className="text-fg-muted">{kept ? null : t("recoveryKit.step.laterHint")}</Caption>
        <Button variant="ghost" size="sm" disabled={saving} onClick={onDone}>
          {kept ? t("recoveryKit.step.done") : t("recoveryKit.step.later")}
        </Button>
      </div>
    </div>
  );
}
