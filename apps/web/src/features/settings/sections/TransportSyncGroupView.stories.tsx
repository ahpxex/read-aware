import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import {
  AppError,
  ERR_SYNC_FILE_TOO_LARGE,
  ERR_SYNC_NETWORK,
  ERR_SYNC_RATE_LIMITED,
  ERR_SYNC_TRANSPORT_MISMATCH,
  ERR_SYNC_UNAUTHORIZED,
} from "@read-aware/core";
import { encodeRecoveryKey } from "@/platform/sync/recovery-key";
import type { SyncProfile } from "@/platform/sync/sync-store";
import type { RegisteredSyncTransport } from "@/platform/sync/transport-registry";
import {
  backlog,
  failed,
  idle,
  snapshot,
  uploadingBook,
  waitingForServer,
} from "@/features/sync/components/sync.fixtures";
import type { SyncBookBacklogRow } from "@/features/sync/hooks/useSyncStatus";
import { NoAccountKeysError, type useSyncConnection } from "../hooks/useSyncConnection";
import { TransportSyncGroupView } from "./TransportSyncGroupView";

const MB = 1024 * 1024;

const webdavTransport: RegisteredSyncTransport = {
  ref: "plugin:webdav-sync:webdav",
  pluginId: "webdav-sync",
  transportId: "webdav",
  generation: 0,
  label: "WebDAV",
  open: () => Promise.reject(new Error("storybook stand-in")),
};

const endpointId = "reader@dav.example.com/ReadAware";

const profile: SyncProfile = {
  syncEnabled: true,
  remoteAccountId: `transport:webdav-sync:webdav:${endpointId}`,
  encryptionKeyRef: "key_local",
  lastPushAt: "2026-06-28T20:14:00.000Z",
  lastPullAt: "2026-06-28T20:14:00.000Z",
};

/** Inert stand-in for the live connection hook; the dialogs never run here. */
const inertSync = {
  status: idle,
  profile,
  connected: true,
  connectedTransport: { ref: webdavTransport.ref, endpointId },
  transports: [webdavTransport],
  busy: false,
  probeTransport: async () => ({ hasKeys: false }),
  connectTransport: async () => {},
  disconnect: async () => {},
  requestSyncNow: async () => {},
} as unknown as ReturnType<typeof useSyncConnection>;

const pendingBook: SyncBookBacklogRow = {
  bookId: "book-1",
  title: "The Left Hand of Darkness",
  byteSize: 18 * MB,
  pushState: "pending",
  lastError: null,
  localBytes: true,
};

/**
 * The Sync group on a `sync:transport` plugin's own settings page (WebDAV
 * Sync, …): the plugin's transports to connect, or — connected through one —
 * backend, status with the manual-cadence reminder, backlog and encryption.
 * Everything comes from the scheduler singleton and Tauri IPC, so the
 * container passes it in and these stories write it out.
 */
const meta = {
  title: "Interface/Settings/TransportSyncGroup",
  component: TransportSyncGroupView,
  parameters: { layout: "padded" },
  args: {
    transports: [webdavTransport],
    status: idle,
    backlog: null,
    bookBacklog: [],
    movingBookTitle: null,
    connectRef: null,
    onConnectRefChange: () => {},
    disconnectOpen: false,
    onDisconnectOpenChange: () => {},
    working: false,
    onSyncNow: () => {},
    onDisconnect: () => {},
    onOpenAccount: () => {},
    sync: inertSync,
  },
} satisfies Meta<typeof TransportSyncGroupView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Connected through this plugin's transport, nothing pending. */
export const Connected: Story = {};

/** Not connected: one row per registered transport with its Connect button. */
export const Disconnected: Story = {
  args: {
    sync: { ...inertSync, connected: false, connectedTransport: null, profile: null },
  },
};

/** Mid-cycle, with the book that is moving right now. */
export const Syncing: Story = {
  args: { status: uploadingBook, movingBookTitle: pendingBook.title, backlog },
};

/** The server took no more for now: the row says when the sync goes on, and Sync now asks at once. */
export const WaitingForServer: Story = {
  args: { status: waitingForServer, backlog: { events: 12, blobs: 82 } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/^The server isn’t accepting more right now\. Sync resumes by itself/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Sync now" })).toBeEnabled();
  },
};

/** The last requested cycle failed; the row speaks in the warning tone. */
export const Failed: Story = {
  args: { status: failed },
};

/** Files the server does not hold yet, listed under the status. */
export const WithBacklog: Story = {
  args: { bookBacklog: [pendingBook, { ...pendingBook, bookId: "book-2", title: "Kindred", pushState: "failed" }] },
};

/** Sync is bound to the relay (or another plugin): this page only points away. */
export const ConnectedElsewhere: Story = {
  args: {
    sync: {
      ...inertSync,
      connectedTransport: null,
      profile: { ...profile, remoteAccountId: "acct_9f4c2b7ae1d0" },
    },
  },
};

/** The disconnect confirmation, as the Backend row opens it. */
export const DisconnectDialogOpen: Story = {
  args: { disconnectOpen: true },
};

/** A transport's failed Sync now, as its status row words it. */
const transportFailure = (code: string) =>
  snapshot({ state: "error", backend: "transport", transportRef: webdavTransport.ref, lastErrorCode: code });

/** Whether the status row offers Sync now: only where trying again can pass. */
async function offersSyncNow({ canvasElement }: { canvasElement: HTMLElement }, offered: boolean) {
  const button = within(canvasElement).queryByRole("button", { name: "Sync now" });
  await (offered ? expect(button).toBeVisible() : expect(button).not.toBeInTheDocument());
}

/**
 * The server refused the username or password: the fix is the plugin's
 * settings above, so Sync now — refused the same way until they change —
 * is not offered.
 */
export const FailedCredentialsRefused: Story = {
  args: { status: transportFailure(ERR_SYNC_UNAUTHORIZED) },
  play: (context) => offersSyncNow(context, false),
};

/** The plugin's server settings changed after connecting: reconnect to adopt them; Sync now can't. */
export const FailedServerSettingsChanged: Story = {
  args: { status: transportFailure(ERR_SYNC_TRANSPORT_MISMATCH) },
  play: (context) => offersSyncNow(context, false),
};

/** Too many requests for now (the server's limit or the app's on the plugin): wait, then Sync now. */
export const FailedRateLimited: Story = {
  args: { status: transportFailure(ERR_SYNC_RATE_LIMITED) },
  play: (context) => offersSyncNow(context, true),
};

/**
 * The server refused a file as larger than it takes (a WebDAV server's 413):
 * its own limit, which no plan changes, so neither the status nor the book's
 * line mentions one, and Sync now can't pass it.
 */
export const FailedFileTooLarge: Story = {
  args: {
    status: transportFailure(ERR_SYNC_FILE_TOO_LARGE),
    bookBacklog: [{ ...pendingBook, byteSize: 640 * MB, pushState: "rejected", lastError: ERR_SYNC_FILE_TOO_LARGE }],
  },
  play: async (context) => {
    const canvas = within(context.canvasElement);
    await expect(
      canvas.getByText(
        "A file is larger than the sync server accepts. It stays on this device, and everything else keeps syncing.",
      ),
    ).toBeVisible();
    await expect(canvas.getByText(/Larger than the sync server accepts — stays on this device/)).toBeVisible();
    await offersSyncNow(context, false);
  },
};

/** Not connected, the connect dialog open on a transport whose check answers with `probe`. */
const connecting = (probeTransport: () => Promise<{ hasKeys: boolean }>) => ({
  connectRef: webdavTransport.ref,
  sync: { ...inertSync, connected: false, connectedTransport: null, profile: null, probeTransport },
});

type PlayContext = Parameters<NonNullable<Story["play"]>>[0];

/** The open connect dialog, once its check has answered with `text`. */
async function dialogSays({ canvasElement }: PlayContext, text: string) {
  const body = within(canvasElement.ownerDocument.body);
  const dialog = await body.findByRole("dialog", { name: "Connect WebDAV" });
  await waitFor(() => expect(within(dialog).getByText(text)).toBeVisible());
  return within(dialog);
}

/** Connect pressed: checking the server the plugin's settings name. */
export const ConnectChecking: Story = {
  args: connecting(() => new Promise(() => {})),
};

/** The server holds nothing yet: this device sets the passphrase. */
export const ConnectEmptyServer: Story = {
  args: connecting(async () => ({ hasKeys: false })),
  play: async (context) => {
    await dialogSays(context, "This server holds no synced data yet — this device will set its encryption passphrase.");
  },
};

/** Another device set the server up: the same passphrase, or the recovery key in its place. */
export const ConnectExistingData: Story = {
  args: connecting(async () => ({ hasKeys: true })),
  play: async (context) => {
    const dialog = await dialogSays(
      context,
      "This server already holds encrypted data. Enter the same passphrase that created it.",
    );
    await expect(dialog.getByRole("button", { name: "Use recovery key instead" })).toBeVisible();
  },
};

/** The server can't be reached: the dialog's own Try again. */
export const ConnectServerUnreachable: Story = {
  args: connecting(() => Promise.reject(new AppError(ERR_SYNC_NETWORK, "connection refused"))),
  play: async (context) => {
    const dialog = await dialogSays(context, "Can’t reach the sync server. Check the connection, then try again.");
    await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
  },
};

/** The server refused the credentials: checking again can't help, Back leads to the settings. */
export const ConnectCredentialsRefused: Story = {
  args: connecting(() => Promise.reject(new AppError(ERR_SYNC_UNAUTHORIZED, "401"))),
  play: async (context) => {
    const dialog = await dialogSays(
      context,
      "The sync server didn’t accept the username or password. Check them in the plugin’s settings.",
    );
    await expect(dialog.getByRole("button", { name: "Back" })).toBeVisible();
    await expect(dialog.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  },
};

/**
 * The folder held keys when checked and was emptied before Connect: the
 * recovery key has nothing to open, so the dialog asks for the passphrase
 * this device sets, and offers no recovery key.
 */
export const ConnectFolderEmptiedSinceCheck: Story = {
  args: {
    ...connecting(async () => ({ hasKeys: true })),
    sync: {
      ...connecting(async () => ({ hasKeys: true })).sync,
      connectTransport: () => Promise.reject(new NoAccountKeysError()),
    },
  },
  play: async (context) => {
    const dialog = await dialogSays(
      context,
      "This server already holds encrypted data. Enter the same passphrase that created it.",
    );
    await userEvent.click(dialog.getByRole("button", { name: "Use recovery key instead" }));
    await userEvent.type(dialog.getByLabelText("Recovery key"), encodeRecoveryKey(new Uint8Array(32).fill(7)));
    await userEvent.click(dialog.getByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(
        dialog.getByText(
          "This server’s folder no longer holds any synced data, so there’s nothing for a recovery key to open. Choose a passphrase to start syncing it from this device.",
        ),
      ).toBeVisible(),
    );
    await expect(dialog.getByLabelText("Encryption passphrase")).toBeVisible();
    await expect(dialog.queryByRole("button", { name: "Use recovery key instead" })).not.toBeInTheDocument();
  },
};
