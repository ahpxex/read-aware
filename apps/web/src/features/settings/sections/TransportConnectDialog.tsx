/**
 * Connect dialog for a plugin-provided sync backend (`sync:transport`).
 *
 * Much shorter than the relay's flow — there is no account and no sign-in
 * token, only "can we reach the server the plugin is configured for" and the
 * E2E passphrase ritual. The probe runs first and also answers whether the
 * remote already holds key material, so the passphrase step can say honestly
 * whether this device SETS the passphrase or must MATCH an existing one — and
 * only in the second case offer the recovery key in its place. The device
 * that sets the passphrase ends on the recovery kit, as the relay's does; the
 * dialog stays mounted across the connect for that (`TransportSyncGroupView`).
 * Server address and credentials live in the plugin's own settings (this
 * dialog opens from that same page) and it deliberately never asks for them.
 *
 * A transport has no automatic cadence, so a successful connect requests the
 * first cycle itself — the user just asked for this remote; making them find
 * "Sync now" next would be a second ask for the same intent.
 */
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button, Caption, Dialog, Spinner, useToast } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { createLogger } from "@/platform/logger";
import type { RegisteredSyncTransport } from "@/platform/sync/transport-registry";
import { contributionText } from "@/i18n/plugin-text";
import { useConnectSecret } from "../hooks/useConnectSecret";
import { describeTransportCheckFailure } from "../lib/sync-failure-copy";
import { useRecoveryKit } from "../hooks/useRecoveryKit";
import { NoAccountKeysError, SyncConnectionBusyError, type useSyncConnection } from "../hooks/useSyncConnection";
import { ConnectSecretField } from "./ConnectSecretField";
import { RecoveryKitStep } from "./RecoveryKitStep";
import { StepForm } from "./StepForm";

const log = createLogger("sync");

type TransportConnectDialogProps = {
  /** The transport being connected; null keeps the dialog closed. */
  transport: RegisteredSyncTransport | null;
  onClose: () => void;
  sync: ReturnType<typeof useSyncConnection>;
};

export function TransportConnectDialog({ transport, onClose, sync }: TransportConnectDialogProps) {
  const { t } = useTranslation("settings");
  const { toast } = useToast();

  type Step =
    | { name: "probing" }
    // `retryable`: whether checking again can answer differently. Refused
    // credentials can't until the plugin's settings change, behind the dialog.
    | { name: "unreachable"; message: string; retryable: boolean }
    | { name: "passphrase"; hasKeys: boolean }
    | { name: "kit" };
  const [step, setStep] = useState<Step>({ name: "probing" });
  const secret = useConnectSecret({
    wrongPassphrase: t("dataSync.transport.wrongPassphrase"),
    wrongRecoveryKey: t("syncConnect.secret.wrongRecoveryKeyTransport"),
    noAccountKeys: t("syncConnect.secret.recoveryKeyNoKeysTransport"),
  });
  const probeAttempt = useRef(0);

  const { probeTransport } = sync;
  const ref = transport?.ref ?? null;
  const label = transport ? contributionText(transport.label) : "";
  // What the kit opens: the server, as the backend row names it.
  const endpointId = sync.connectedTransport?.ref === ref ? sync.connectedTransport?.endpointId : null;
  const kit = useRecoveryKit(endpointId ? `${label} · ${endpointId}` : label || null);

  const probe = async (targetRef: string) => {
    const attempt = ++probeAttempt.current;
    setStep({ name: "probing" });
    try {
      const { hasKeys } = await probeTransport(targetRef);
      if (attempt !== probeAttempt.current) return;
      setStep({ name: "passphrase", hasKeys });
    } catch (error) {
      if (attempt !== probeAttempt.current) return;
      if (error instanceof SyncConnectionBusyError) {
        setStep({ name: "unreachable", message: t("dataSync.transport.checkFailed"), retryable: true });
        return;
      }
      log.error("sync transport probe failed", error);
      const failure = describeTransportCheckFailure(error, t("dataSync.transport.checkFailed"));
      setStep({ name: "unreachable", message: failure.body, retryable: failure.retryable });
    }
  };

  // Fresh ritual per opening: no secret and no probe verdict survives from a
  // previous attempt or a different transport.
  // The ritual is keyed by the transport; `probe` reads the current sync ports.
  const startRitual = useEffectEvent((targetRef: string | null) => {
    secret.reset();
    if (targetRef) void probe(targetRef);
    else probeAttempt.current += 1;
  });
  useEffect(() => {
    startRitual(ref);
  }, [ref]);

  const handleClose = () => {
    if (sync.busy || kit.saving) return;
    // Secret fields never linger in mounted dialog state.
    secret.reset();
    onClose();
  };

  const handleConnect = async () => {
    if (!transport) return;
    const typed = secret.read();
    if (!typed) return;
    try {
      const { createdKeys } = await sync.connectTransport(transport.ref, typed);
      secret.reset();
      toast({
        variant: "success",
        title: t("dataSync.noticeDone"),
        description: t("syncConnect.connected"),
      });
      // Outcome lands in the status row (error state, last sync time); the
      // scheduler already logged the failure with its cause.
      void sync.requestSyncNow().catch(() => {});
      // This device chose the passphrase: offer the kit that stands in for it.
      if (createdKeys) setStep({ name: "kit" });
      else onClose();
    } catch (error) {
      if (error instanceof SyncConnectionBusyError) return;
      if (secret.refuse(error)) {
        // The folder held keys when it was checked and holds none now: this
        // device sets the passphrase, as on a folder that never had any.
        if (error instanceof NoAccountKeysError) setStep({ name: "passphrase", hasKeys: false });
        return;
      }
      log.error("transport connect failed", error);
      toast({
        variant: "destructive",
        title: t("dataSync.failed.connect"),
        description: describeTransportCheckFailure(error, t("dataSync.transport.checkFailed")).body,
      });
    }
  };

  return (
    <Dialog
      open={transport !== null}
      onClose={handleClose}
      title={t("dataSync.transport.connectTitle", { label })}
      className="max-h-full overflow-y-auto"
    >
      {step.name === "probing" ? (
        <div className="flex min-h-24 items-center justify-center gap-2 text-fg-muted">
          <Spinner size="sm" />
          <Caption>{t("dataSync.transport.checking")}</Caption>
        </div>
      ) : step.name === "unreachable" ? (
        <div className="space-y-4">
          <p className="text-caption leading-relaxed text-danger">{step.message}</p>
          <Caption className="text-fg-muted">{t("dataSync.transport.settingsHint")}</Caption>
          <div className="flex justify-end">
            {step.retryable ? (
              <Button
                size="sm"
                disabled={sync.busy}
                onClick={() => {
                  if (ref) void probe(ref);
                }}
              >
                {t("dataSync.transport.retry")}
              </Button>
            ) : (
              // Checking again would be refused the same way: the fix is in
              // the plugin's settings this dialog opened over.
              <Button size="sm" onClick={handleClose}>
                {t("syncConnect.back")}
              </Button>
            )}
          </div>
        </div>
      ) : step.name === "passphrase" ? (
        <StepForm className="space-y-4" onSubmit={() => void handleConnect()}>
          <p className="text-caption leading-relaxed text-fg-muted">
            {step.hasKeys ? t("dataSync.transport.existingRemote") : t("dataSync.transport.freshRemote")}
          </p>
          <ConnectSecretField secret={secret} creating={!step.hasKeys} />
          <div className="flex items-center justify-between gap-2">
            <Button variant="ghost" size="sm" onClick={handleClose}>
              {t("syncConnect.back")}
            </Button>
            <Button type="submit" size="sm" disabled={sync.busy}>
              {sync.busy ? t("syncConnect.connecting") : t("syncConnect.connect")}
            </Button>
          </div>
        </StepForm>
      ) : (
        <RecoveryKitStep
          kept={kit.kept !== null}
          saving={kit.saving}
          onSave={() => {
            void kit.save().then((saved) => {
              if (saved) onClose();
            });
          }}
          onCopy={() => void kit.copy()}
          onDone={onClose}
        />
      )}
    </Dialog>
  );
}
