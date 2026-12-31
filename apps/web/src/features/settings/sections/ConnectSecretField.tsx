/**
 * The secret a connect dialog asks for: the encryption passphrase, or — on
 * an account that already has one — the recovery key in its place, behind a
 * quiet switch. Shared by the relay's and a plugin transport's dialog; the
 * state is `useConnectSecret`'s.
 */
import { Button, TextField } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { useConnectSecret } from "../hooks/useConnectSecret";

type ConnectSecretFieldProps = {
  secret: ReturnType<typeof useConnectSecret>;
  /** This device sets the passphrase (no device has yet): no recovery key exists to use. */
  creating: boolean;
};

export function ConnectSecretField({ secret, creating }: ConnectSecretFieldProps) {
  const { t } = useTranslation("settings");
  return (
    <div className="space-y-2">
      {secret.mode === "recoveryKey" && !creating ? (
        <TextField
          key="recoveryKey"
          ref={secret.fieldRef}
          label={t("syncConnect.secret.recoveryKeyLabel")}
          value={secret.value}
          onChange={(event) => secret.setValue(event.target.value)}
          helperText={t("syncConnect.secret.recoveryKeyHint")}
          error={secret.error ?? undefined}
          placeholder="1XXXX-XXXXX-XXXXX-…"
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          textSize="code"
        />
      ) : (
        <TextField
          key="passphrase"
          ref={secret.fieldRef}
          label={t("syncConnect.secret.passphraseLabel")}
          type="password"
          value={secret.value}
          onChange={(event) => secret.setValue(event.target.value)}
          helperText={t(creating ? "syncConnect.secret.createHint" : "syncConnect.secret.enterHint")}
          error={secret.error ?? undefined}
          autoComplete={creating ? "new-password" : "current-password"}
        />
      )}
      {!creating && (
        <Button
          variant="link"
          size="sm"
          className="h-auto text-label text-fg-muted"
          onClick={() => secret.switchMode(secret.mode === "passphrase" ? "recoveryKey" : "passphrase")}
        >
          {secret.mode === "passphrase"
            ? t("syncConnect.secret.useRecoveryKey")
            : t("syncConnect.secret.usePassphrase")}
        </Button>
      )}
    </div>
  );
}
