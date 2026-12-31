/**
 * The secret field of a connect dialog — the relay's and a plugin
 * transport's alike: a passphrase, or (on an account that already has one)
 * the recovery key in its place. Owns the field's mode, value and error;
 * turns what was typed into the `EncryptionSecret` the connect command takes,
 * and a refused secret back into a field error.
 *
 * Nothing typed survives a mode switch or a reset: a passphrase field never
 * lingers in mounted state after it stops being the question.
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@/i18n";
import { InvalidRecoveryKeyError, parseRecoveryKey } from "@/platform/sync/recovery-key";
import {
  MIN_PASSPHRASE_LENGTH,
  NoAccountKeysError,
  WrongPassphraseError,
  WrongRecoveryKeyError,
  type EncryptionSecret,
} from "./useSyncConnection";

export type ConnectSecretMode = "passphrase" | "recoveryKey";

export function useConnectSecret(messages: {
  /** The connect target's "that passphrase doesn't match" line. */
  wrongPassphrase: string;
  /** The connect target's "that recovery key isn't for this" line. */
  wrongRecoveryKey: string;
  /**
   * The connect target's "there is nothing for a recovery key to open" line,
   * for a target that reads its key material afresh when connecting (a plugin
   * transport's folder, which may have been emptied since it was checked). The
   * relay connects with the key material its sign-in returned, and offers the
   * recovery key only when that holds keys, so it never meets this refusal.
   */
  noAccountKeys?: string;
}) {
  const { t } = useTranslation("settings");
  const [mode, setMode] = useState<ConnectSecretMode>("passphrase");
  const [value, setValue] = useState("");
  const [error, setErrorText] = useState<string | null>(null);
  /** Counts the secrets turned back: each puts the reader on the field that says why. */
  const [refusals, setRefusals] = useState(0);
  const fieldRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (refusals > 0) fieldRef.current?.focus();
  }, [refusals]);

  const setError = (reason: string | null) => {
    setErrorText(reason);
    if (reason !== null) setRefusals((count) => count + 1);
  };

  const reset = () => {
    setMode("passphrase");
    setValue("");
    setError(null);
  };

  /** The secret to connect with, or null after putting the reason on the field. */
  const read = (): EncryptionSecret | null => {
    if (mode === "passphrase") {
      if (value.length < MIN_PASSPHRASE_LENGTH) {
        setError(t("syncConnect.secret.tooShort"));
        return null;
      }
      setError(null);
      return { kind: "passphrase", passphrase: value };
    }
    try {
      const masterKey = parseRecoveryKey(value);
      setError(null);
      return { kind: "recoveryKey", masterKey };
    } catch (failure) {
      if (!(failure instanceof InvalidRecoveryKeyError)) throw failure;
      setError(
        t(
          failure.reason === "checksum"
            ? "syncConnect.secret.recoveryKeyTypo"
            : failure.reason === "version"
              ? "syncConnect.secret.recoveryKeyNewer"
              : "syncConnect.secret.recoveryKeyIncomplete",
        ),
      );
      return null;
    }
  };

  /** Show a refused secret on the field. False when `failure` is not a refusal. */
  const refuse = (failure: unknown): boolean => {
    // The recovery-key refusal is a kind of wrong passphrase: check it first.
    if (failure instanceof WrongRecoveryKeyError) setError(messages.wrongRecoveryKey);
    else if (failure instanceof WrongPassphraseError) setError(messages.wrongPassphrase);
    else if (failure instanceof NoAccountKeysError && messages.noAccountKeys) {
      // No key exists to recover: the question is the passphrase to set.
      setMode("passphrase");
      setValue("");
      setError(messages.noAccountKeys);
    } else return false;
    return true;
  };

  return {
    mode,
    value,
    error,
    fieldRef,
    setValue: (next: string) => {
      setValue(next);
      setError(null);
    },
    switchMode: (next: ConnectSecretMode) => {
      setMode(next);
      setValue("");
      setError(null);
    },
    reset,
    read,
    refuse,
  };
}
