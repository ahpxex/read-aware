import type { Meta, StoryObj } from "@storybook/react-vite";
import { SettingsRow } from "@read-aware/ui";
import { SettingsGroup } from "../components/SettingsGroup";
import {
  accountInfo,
  disabled,
  idle,
  relayProfile,
  unauthenticated,
  viaWebdav,
  webdavTransport,
} from "../../sync/components/sync.fixtures";
import { inertSync } from "../../../story-support/sync-connection";
import { AccountPanelView } from "./AccountPanelView";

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
    quotaBlocked: false,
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
    purchaseAllowed: true,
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
  args: { accountInfo: accountInfo("free", { blobBytesUsed: 50 * MB }), quotaBlocked: true },
};

/**
 * Non-US iOS storefront: Apple forbids external purchase links, so the plan
 * keeps its facts and loses the price and every button.
 */
export const PurchaseForbidden: Story = {
  args: { purchaseAllowed: false },
};

/** Over quota where purchase links are forbidden: the same calm facts. */
export const OverQuotaPurchaseForbidden: Story = {
  args: { ...OverQuota.args, purchaseAllowed: false },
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

/** Offline: the account never answered, so the email is the short account id. */
export const OfflineAccountInfo: Story = {
  args: { accountInfo: null },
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

/**
 * Where the account's Devices and Security groups go: the page renders the
 * groups passed as `devices` and `security` between Plan & usage and Delete
 * account. These stand-ins only mark the slots.
 */
export const WithDeviceAndSecuritySlots: Story = {
  args: {
    devices: (
      <SettingsGroup title="Devices">
        <SettingsRow borderless title="Devices group" description="AccountDevicesGroup renders here." />
      </SettingsGroup>
    ),
    security: (
      <SettingsGroup title="Security">
        <SettingsRow borderless title="Security group" description="AccountSecurityGroup renders here." />
      </SettingsGroup>
    ),
  },
};
