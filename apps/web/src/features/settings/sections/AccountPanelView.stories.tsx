import type { Meta, StoryObj } from "@storybook/react-vite";
import type { AccountDevice } from "@read-aware/core";
import {
  accountInfo,
  disabled,
  idle,
  relayProfile,
  unauthenticated,
  viaWebdav,
  webdavTransport,
} from "@/features/sync/components/sync.fixtures";
import { inertSync } from "@/story-support/sync-connection";
import { AccountDevicesGroupView } from "./AccountDevicesGroupView";
import { AccountPanelView } from "./AccountPanelView";
import { AccountSecurityGroupView } from "./AccountSecurityGroupView";

const MB = 1024 * 1024;

/**
 * Settings → Account: who is signed in, the plan and what it is worth, the
 * account's devices and security, and — at the bottom, quietly — deleting it.
 * Signed out, the page makes the case for an account in one paragraph.
 *
 * The data comes from the scheduler, the relay and Tauri IPC, which Storybook
 * cannot reach, so the container passes it in and these stories write it out.
 */
const meta = {
  title: "Interface/Settings/AccountPanel",
  component: AccountPanelView,
  parameters: { layout: "fullscreen" },
  args: {
    supported: true,
    status: idle,
    profile: relayProfile,
    accountInfo: accountInfo("free"),
    quotaBlock: null,
    onRetryAccount: () => {},
    connectOpen: false,
    onConnectOpenChange: () => {},
    disconnectOpen: false,
    onDisconnectOpenChange: () => {},
    onDisconnect: () => {},
    deleteAccountOpen: false,
    onDeleteAccountOpenChange: () => {},
    accountBusy: false,
    onDeleteAccount: () => {},
    onOpenTransportSettings: () => {},
    purchaseChannel: "web",
    purchaseBusy: false,
    onCheckout: () => {},
    onOpenPortal: () => {},
    sync: inertSync(),
  },
} satisfies Meta<typeof AccountPanelView>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Signed in on the free plan: the plan, its space for book files, and what
 * the next plan adds, with its price and a button that starts its checkout.
 */
export const ConnectedFree: Story = {};

/** Nearly full: the meter says so; the comparison stays the same. */
export const NearQuota: Story = {
  args: { accountInfo: accountInfo("free", { blobBytesUsed: 46 * MB }) },
};

/**
 * Full: the comparison becomes the offer that answers it, led by what still
 * works. Informational, not an error — no red anywhere.
 */
export const OverQuota: Story = {
  args: { accountInfo: accountInfo("free", { blobBytesUsed: 50 * MB }), quotaBlock: "files" },
};

/**
 * Synced reading data close to its fair-use ceiling: only now does the page
 * mention it, as a quiet meter; the comparison is still the usual one.
 */
export const ReadingDataNearCeiling: Story = {
  args: { accountInfo: accountInfo("free", { recordBytesUsed: 900 * MB }) },
};

/**
 * Reading data at its ceiling: the offer is more room for reading data
 * alone — never book storage, which is not what ran out.
 */
export const ReadingDataFull: Story = {
  args: { accountInfo: accountInfo("free", { recordBytesUsed: 1024 * MB }), quotaBlock: "records" },
};

/**
 * iPhone and iPad: plans are bought from the App Store, whose prices open in a
 * dialog of their own.
 */
export const AppStore: Story = {
  args: { purchaseChannel: "app-store" },
};

/** A plan bought on the website, on an iPhone: its facts, and no way to buy or change it. */
export const BoughtOnTheWebsite: Story = {
  args: { accountInfo: accountInfo("sync"), purchaseChannel: "app-store" },
};

/**
 * Paying for Pro: built-in AI has its own meter, Manage subscription opens the
 * portal, and the next plan up changes through the portal too.
 */
export const ConnectedPaid: Story = {
  args: { accountInfo: accountInfo("pro") },
};

/** Paying for Sync: the next plan up is Pro, whose news is built-in AI. */
export const ConnectedSyncPlan: Story = {
  args: { accountInfo: accountInfo("sync", { blobBytesUsed: 2.4 * 1024 * MB }) },
};

/** The top of the ladder: no next plan to compare with. */
export const ConnectedMax: Story = {
  args: { accountInfo: accountInfo("max", { blobBytesUsed: 18 * 1024 * MB, aiCreditsUsed: 27_400 }) },
};

/** A paid plan the operator granted, with no subscription: facts, no buttons. */
export const GrantedPlan: Story = {
  args: { accountInfo: accountInfo("pro", { hasBilling: false }) },
};

/** Staff: no limits and never an offer. */
export const ConnectedStaff: Story = {
  args: { accountInfo: accountInfo("staff", { blobBytesUsed: 3.1 * 1024 * MB, aiCreditsUsed: 9_120 }) },
};

/** Loading: the relay has not answered yet; the email is the short account id meanwhile. */
export const LoadingAccountInfo: Story = {
  args: { accountInfo: null },
};

/** Offline: the account never answered; the plan shows once the device is back. */
export const OfflineAccountInfo: Story = {
  args: { accountInfo: null, accountUnavailable: { kind: "offline" } },
};

/** The relay could not give the plan (here, down for a moment): said in its place, with a retry. */
export const AccountInfoFailed: Story = {
  args: {
    accountInfo: null,
    accountUnavailable: {
      kind: "failed",
      message: "The sync server is temporarily unavailable. It will retry automatically.",
      retryable: true,
    },
  },
};

/** Reading the account found the session ended before a sync cycle did. */
export const AccountInfoSignedOut: Story = {
  args: { accountInfo: null, accountUnavailable: { kind: "signedOut" } },
};

/** The session ended: Sign in again sits beside Sign out, and nothing is lost. */
export const SessionEnded: Story = {
  args: { status: unauthenticated },
};

/** Signed out: the case for an account, and the button into sign-in. */
export const Disconnected: Story = {
  args: {
    status: disabled,
    profile: null,
    accountInfo: null,
    sync: inertSync({ connected: false, profile: null, status: disabled }),
  },
};

/** Synced through the WebDAV plugin: the page points to it; plans are for accounts. */
export const ViaTransport: Story = {
  args: {
    profile: viaWebdav.profile,
    accountInfo: null,
    sync: inertSync({ ...viaWebdav, transports: [webdavTransport] }),
  },
};

/** The transport's plugin is off or gone: disconnecting it lives here. */
export const TransportPluginUnavailable: Story = {
  args: { profile: viaWebdav.profile, accountInfo: null, sync: inertSync(viaWebdav) },
};

/** The web build, which has no accounts. */
export const Unsupported: Story = {
  args: { supported: false },
};

/** Signing out of this device: everything here stays. */
export const SignOutConfirmation: Story = {
  args: { disconnectOpen: true },
};

/** Deleting a paying account also cancels the subscription, and says so. */
export const DeleteAccountDialog: Story = {
  args: { deleteAccountOpen: true, accountInfo: accountInfo("pro") },
};

const NOW = Date.parse("2026-12-20T12:00:00.000Z");

function device(id: string, patch: Partial<AccountDevice>): AccountDevice {
  return {
    id,
    name: null,
    platform: null,
    createdAt: "2026-09-20T12:00:00.000Z",
    lastSeenAt: new Date(NOW).toISOString(),
    current: false,
    ...patch,
  };
}

/** The account's devices as the Devices group lists them, this Mac first. */
const devicesGroup = (
  <AccountDevicesGroupView
    devices={{
      status: "ready",
      devices: [
        device("0f3a", { name: "Ada's MacBook Pro", platform: "macos", current: true }),
        device("51c2", { name: "iPhone", platform: "ios", lastSeenAt: new Date(NOW - 12 * 60_000).toISOString() }),
        device("a4e0", {
          name: "Pixel 9",
          platform: "android",
          lastSeenAt: new Date(NOW - 3 * 86_400_000).toISOString(),
        }),
      ],
    }}
    now={NOW}
    onRetry={() => {}}
    confirming={null}
    signingOut={false}
    onRequestSignOut={() => {}}
    onCancelSignOut={() => {}}
    onConfirmSignOut={() => {}}
  />
);

/** The Security group with the recovery kit not saved yet. */
const securityGroup = (
  <AccountSecurityGroupView
    kept={null}
    saving={false}
    revealedKey={null}
    onSave={() => {}}
    onCopy={() => {}}
    onReveal={() => {}}
    onHide={() => {}}
  />
);

/**
 * The whole page for a free account, with the Devices and Security groups
 * the container drops into the `devices` and `security` slots, between Plan
 * & usage and Delete account.
 */
export const WithDevicesAndSecurity: Story = {
  args: { devices: devicesGroup, security: securityGroup },
};

/** Synced through a plugin: the pointer to its page, and the account key's recovery kit under it. */
export const ViaTransportWithSecurity: Story = {
  args: {
    profile: viaWebdav.profile,
    accountInfo: null,
    sync: inertSync({ ...viaWebdav, transports: [webdavTransport] }),
    security: securityGroup,
  },
};
