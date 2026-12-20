import type { DomainActor } from "../../../platform/domain-actor";
/**
 * Sync-account state for the Data & Sync panel: the live scheduler status,
 * the persisted profile, and the connect / disconnect / sync-now actions.
 * All policy lives in platform/sync — this hook is the React adapter.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { AppError, ERR_SYNC_TRANSPORT_UNAVAILABLE } from "@read-aware/core";
import { i18n } from "../../../i18n";
import {
  establishEncryption,
  establishEncryptionWithStore,
  NoAccountKeysError,
  transportKeyMaterialStore,
  verifySignInToken,
  WrongPassphraseError,
  WrongRecoveryKeyError,
  type EncryptionSecret,
  type SignInVerification,
} from "../../../platform/sync/connect";
import {
  getSyncConnectionBusy,
  runSyncConnectionOperation,
  subscribeSyncConnectionBusy,
  SyncConnectionBusyError,
} from "../../../platform/sync/connection-operation";
import { currentDeviceLabel } from "../../../platform/sync/device-identity";
import { createRelayClient } from "../../../platform/sync/relay-client";
import { withTransportSession } from "../../../platform/sync/transport-session-scope";
import {
  disconnectSync,
  getSyncStatusSnapshot,
  persistConnection,
  persistTransportConnection,
  relayBaseUrl,
  subscribeSyncStatus,
  syncNow,
  syncRelayClient,
} from "../../../platform/sync/sync-scheduler";
import { getSyncProfileSnapshot, subscribeSyncProfile } from "../../../platform/sync/sync-store";
import {
  findSyncTransport,
  listSyncTransports,
  onSyncTransportsChanged,
  parseTransportAccountId,
  type RegisteredSyncTransport,
} from "../../../platform/sync/transport-registry";

export { NoAccountKeysError, SyncConnectionBusyError, WrongPassphraseError, WrongRecoveryKeyError };
export type { EncryptionSecret };

/** What a finished connect tells the dialog that ran it. */
export type ConnectOutcome = {
  /** This device set the account's passphrase: it offers the recovery kit next. */
  createdKeys: boolean;
};

/** "abc" | "…#abc" | "…/abc" → "abc": accept a pasted link or a bare token. */
export function parseMagicToken(input: string): string {
  const trimmed = input.trim();
  const afterHash = trimmed.includes("#") ? trimmed.slice(trimmed.indexOf("#") + 1) : trimmed;
  const afterSlash = afterHash.includes("/") ? afterHash.slice(afterHash.lastIndexOf("/") + 1) : afterHash;
  return afterSlash;
}

export const MIN_PASSPHRASE_LENGTH = 8;

export function useSyncConnection() {
  const status = useSyncExternalStore(subscribeSyncStatus, getSyncStatusSnapshot);
  const busy = useSyncExternalStore(subscribeSyncConnectionBusy, getSyncConnectionBusy, getSyncConnectionBusy);
  // One snapshot for every panel showing the connection; the commands below
  // publish what they persist (see sync-store).
  const profile = useSyncExternalStore(subscribeSyncProfile, getSyncProfileSnapshot, getSyncProfileSnapshot);

  const connected = Boolean(profile?.syncEnabled && profile.remoteAccountId);
  /** Non-null when the connection is a plugin transport, not the relay. */
  const connectedTransport = connected ? parseTransportAccountId(profile?.remoteAccountId) : null;

  // Plugin-provided sync backends, live against plugin enable/disable.
  const [transports, setTransports] = useState<RegisteredSyncTransport[]>(() => listSyncTransports());
  useEffect(() => onSyncTransportsChanged(() => setTransports(listSyncTransports())), []);

  const sendLink = useCallback(
    (email: string): Promise<string | null> =>
      runSyncConnectionOperation(async () => {
        // The active app locale rides along so the email (and the landing page
        // its link opens) render in the user's language.
        const response = await syncRelayClient().requestMagicLink(email.trim(), i18n.language);
        return response.devToken ?? null;
      }),
    [],
  );

  /** Phase 1: burn the token, learn WHICH account it opened. The dialog
   *  shows `email` to the user before ever asking for a passphrase — a token
   *  can be delivered by a third party (deep link, paste), and the identity
   *  is the only thing that makes an attacker's account look like one. */
  const verifyToken = useCallback(
    (tokenInput: string): Promise<SignInVerification> =>
      runSyncConnectionOperation(async () =>
        verifySignInToken(
          createRelayClient({ baseUrl: relayBaseUrl(), session: () => null }),
          parseMagicToken(tokenInput),
          // The session this opens shows in the account's device list by this name.
          await currentDeviceLabel(),
        ),
      ),
    [],
  );

  /** Phase 2: passphrase (or recovery key) → master key → durable
   *  connection. Takes the verification phase 1 returned — there is no path
   *  to a passphrase that didn't pass through the email being shown. */
  const finishConnect = useCallback(
    (verification: SignInVerification, secret: EncryptionSecret, source?: DomainActor): Promise<ConnectOutcome> =>
      runSyncConnectionOperation(async (origin) => {
        // The fresh session lives in this closure until the whole connect
        // succeeds — establishEncryption's publishKeys must already carry it
        // (the regression that once burned a live sign-in token), while
        // nothing durable is written before persistConnection.
        const { masterKeyBase64, createdKeys } = await establishEncryption(
          createRelayClient({
            baseUrl: relayBaseUrl(),
            session: () => verification.session,
          }),
          verification,
          secret,
        );
        await persistConnection(
          {
            session: verification.session,
            accountId: verification.accountId,
            masterKeyBase64,
          },
          origin,
        );
        return { createdKeys };
      }, source),
    [],
  );

  const disconnect = useCallback(
    (source?: DomainActor): Promise<void> =>
      runSyncConnectionOperation(async (origin) => {
        await disconnectSync(origin);
      }, source),
    [],
  );

  const deleteAccount = useCallback(
    (source?: DomainActor): Promise<void> =>
      runSyncConnectionOperation(async (origin) => {
        // Keep the account/session stable through both remote deletion and local disconnect.
        await syncRelayClient().deleteAccount();
        await disconnectSync(origin);
      }, source),
    [],
  );

  const openTransport = async (ref: string) => {
    const transport = findSyncTransport(ref);
    if (!transport) {
      throw new AppError(ERR_SYNC_TRANSPORT_UNAVAILABLE, `sync transport "${ref}" is not registered`);
    }
    return transport.open();
  };

  /** Reachability + credential check against the transport's CURRENT
   *  settings, reporting whether the remote already holds key material —
   *  which decides the passphrase step's wording (set vs. re-enter). */
  const probeTransport = useCallback(
    (ref: string): Promise<{ hasKeys: boolean }> =>
      runSyncConnectionOperation(async () => {
        const session = await openTransport(ref);
        return withTransportSession(session, async () => {
          await session.probe();
          const keys = await transportKeyMaterialStore(session).load();
          return { hasKeys: keys !== null };
        });
      }),
    [],
  );

  /** The transport counterpart of `finishConnect`: passphrase (or recovery
   *  key) ritual against the remote's key-material object, then a durable
   *  profile binding. */
  const connectTransport = useCallback(
    (ref: string, secret: EncryptionSecret, source?: DomainActor): Promise<ConnectOutcome> =>
      runSyncConnectionOperation(async (origin) => {
        const session = await openTransport(ref);
        const { masterKeyBase64, createdKeys } = await withTransportSession(session, () =>
          establishEncryptionWithStore(transportKeyMaterialStore(session), secret),
        );
        await persistTransportConnection(
          {
            ref,
            endpointId: session.endpointId,
            masterKeyBase64,
          },
          origin,
        );
        return { createdKeys };
      }, source),
    [],
  );

  const requestSyncNow = useCallback(async (): Promise<void> => {
    await syncNow();
  }, []);

  return {
    status,
    profile,
    connected,
    connectedTransport,
    transports,
    busy,
    sendLink,
    verifyToken,
    finishConnect,
    probeTransport,
    connectTransport,
    disconnect,
    deleteAccount,
    requestSyncNow,
  };
}
