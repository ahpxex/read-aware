/**
 * The live sync connection (`useSyncConnection`) for Storybook: a stand-in
 * the settings stories hand to the dialogs they render, connected to the
 * relay unless patched. Nothing here talks to a scheduler or the relay —
 * sending a link answers with no echoed token, and checking a sign-in link
 * fails, as it would without a relay.
 *
 * This is story-only support code; nothing in the product imports it.
 */
import type { SignInVerification } from "../platform/sync/connect";
import type { useSyncConnection } from "../features/settings/hooks/useSyncConnection";
import { idle, relayProfile } from "../features/sync/components/sync.fixtures";

export type StorySyncConnection = ReturnType<typeof useSyncConnection>;

export function inertSync(patch: Partial<StorySyncConnection> = {}): StorySyncConnection {
  return {
    status: idle,
    profile: relayProfile,
    connected: true,
    connectedTransport: null,
    transports: [],
    busy: false,
    sendLink: async () => null,
    verifyToken: (): Promise<SignInVerification> => Promise.reject(new Error("Storybook has no sync relay")),
    finishConnect: async () => ({ createdKeys: false }),
    probeTransport: async () => ({ hasKeys: false }),
    connectTransport: async () => ({ createdKeys: false }),
    disconnect: async () => {},
    deleteAccount: async () => {},
    requestSyncNow: async () => {},
    ...patch,
  };
}
