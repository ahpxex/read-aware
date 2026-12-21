import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import {
  AppError,
  ERR_DB_LOCKED,
  ERR_SYNC_FILE_TOO_LARGE,
  ERR_SYNC_MISDIRECTED,
  ERR_SYNC_PASSPHRASE,
  ERR_SYNC_QUOTA,
  ERR_SYNC_RECORD_QUOTA,
  ERR_SYNC_SERVER,
} from "@read-aware/core";
import {
  accountInfo,
  backlog,
  bookRow,
  failed,
  idle,
  snapshot,
  unauthenticated,
  uploadingBook,
  viaWebdav,
  webdavTransport,
} from "@/features/sync/components/sync.fixtures";
import { inertSync } from "@/story-support/sync-connection";
import { SyncGroupView } from "./SyncGroupView";

const MB = 1024 * 1024;

/**
 * The Sync group of Data & Sync: the mechanics of syncing. What sync is doing
 * now, which books still wait to upload and why — and, only when a limit is
 * that reason, the plan that would make room. The account itself (who, which
 * plan, signing out) is the Account page, which these rows point to.
 *
 * Every input comes from somewhere Storybook can't reach — the scheduler
 * singleton, the relay, Tauri IPC — so the container passes them in and these
 * stories write them out.
 */
const meta = {
  title: "Interface/Settings/SyncGroup",
  component: SyncGroupView,
  parameters: { layout: "padded" },
  args: {
    supported: true,
    status: idle,
    accountInfo: accountInfo("free"),
    backlog: null,
    bookBacklog: [],
    movingBookTitle: null,
    onSyncNow: () => {},
    onOpenAccount: () => {},
    onOpenTransportSettings: () => {},
    purchaseAllowed: true,
    purchaseBusy: false,
    onCheckout: () => {},
    onOpenPortal: () => {},
    sync: inertSync(),
  },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SyncGroupView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Connected and settled — one row, the everyday state. */
export const Connected: Story = {};

/** Not signed in: the group says sync is off and leads to the Account page. */
export const Disconnected: Story = {
  args: { accountInfo: null, sync: inertSync({ connected: false, profile: null }) },
};

/** The web build, which has no store and no sync at all. */
export const Unsupported: Story = {
  args: { supported: false },
};

/** A cycle running, with the book in flight named and part progress shown. */
export const Syncing: Story = {
  args: { status: uploadingBook, movingBookTitle: "Pale Fire", backlog },
};

/** Settled but with work still waiting to send. */
export const PendingBacklog: Story = {
  args: { backlog },
};

/**
 * The store could not count what waits, nor list the books: said as such,
 * never as an outbox with nothing in it.
 */
export const BacklogUnreadable: Story = {
  args: {
    backlogError: new AppError(ERR_DB_LOCKED, "database is locked"),
    bookBacklog: null,
    bookBacklogError: new AppError(ERR_DB_LOCKED, "database is locked"),
  },
};

/** Never synced on this device yet. */
export const NeverSynced: Story = {
  args: { status: snapshot({ lastSyncAt: null, lastCycle: null }) },
};

/** A cycle that failed and will retry: stated plainly, not in red. */
export const CycleFailed: Story = {
  args: { status: failed },
};

type PlayContext = { canvasElement: HTMLElement };

/** The status row's one control: Sync now where trying again can pass, else the fix, or none. */
async function statusOffers({ canvasElement }: PlayContext, offer: "Sync now" | "See plan" | "Open Account" | null) {
  const canvas = within(canvasElement);
  for (const name of ["Sync now", "See plan", "Open Account"] as const) {
    const button = canvas.queryByRole("button", { name });
    await (name === offer ? expect(button).toBeVisible() : expect(button).not.toBeInTheDocument());
  }
}

/** The relay is down: the row says it retries by itself, and Sync now stays offered. */
export const ServerUnavailable: Story = {
  args: { status: snapshot({ state: "error", lastErrorCode: ERR_SYNC_SERVER }) },
  play: (context) => statusOffers(context, "Sync now"),
};

/**
 * Synced reading data at its fair-use limit: the longest status line, beside
 * what still waits. Syncing again can't make room, so the row leads to the
 * plan in place of Sync now.
 */
export const ReadingDataFull: Story = {
  args: {
    status: snapshot({ state: "error", lastErrorCode: ERR_SYNC_RECORD_QUOTA }),
    backlog: { ...backlog, events: 12, blobs: 0 },
  },
  play: (context) => statusOffers(context, "See plan"),
};

/** The library space is full: See plan, not Sync now. */
export const LibrarySpaceFull: Story = {
  args: { status: snapshot({ state: "error", lastErrorCode: ERR_SYNC_QUOTA }) },
  play: (context) => statusOffers(context, "See plan"),
};

/** The passphrase doesn't open the account's data: the Account page signs in with the right one. */
export const PassphraseRefused: Story = {
  args: { status: snapshot({ state: "error", lastErrorCode: ERR_SYNC_PASSPHRASE }) },
  play: (context) => statusOffers(context, "Open Account"),
};

/** Another service answers at the relay's address: no button can fix that, so none is offered. */
export const AnotherServiceAnswers: Story = {
  args: { status: snapshot({ state: "error", lastErrorCode: ERR_SYNC_MISDIRECTED }) },
  play: (context) => statusOffers(context, null),
};

/** The session ended: Sync now would fail, so the row leads to the Account page. */
export const SessionRejected: Story = {
  args: { status: unauthenticated },
};

/** Books whose files are not synced yet, each with its reason. */
export const BookBacklog: Story = {
  args: {
    bookBacklog: [
      bookRow("b1", "Pale Fire"),
      bookRow("b2", "The Sea, The Sea", { pushState: "failed", lastError: "network timeout" }),
      bookRow("b4", "Tractatus Logico-Philosophicus", { localBytes: false, byteSize: null }),
    ],
  },
};

/**
 * The library space is full: the waiting books say so calmly, and the plan
 * with more room is offered right under them — what still works first.
 */
export const StorageFull: Story = {
  args: {
    accountInfo: accountInfo("free", { blobBytesUsed: 50 * MB }),
    bookBacklog: [
      bookRow("b3", "The Annals of the Former World", {
        byteSize: 34 * MB,
        pushState: "rejected",
        lastError: ERR_SYNC_QUOTA,
      }),
    ],
  },
};

/** The same, where purchase links are forbidden: facts only, no price or button. */
export const StorageFullPurchaseForbidden: Story = {
  args: { ...StorageFull.args, purchaseAllowed: false },
};

/** A paying account full on Sync is offered Max through the subscription portal. */
export const StorageFullOnPaidPlan: Story = {
  args: {
    ...StorageFull.args,
    accountInfo: accountInfo("sync", { blobBytesUsed: 10 * 1024 * MB }),
  },
};

/** A book too large for the plan: the plan that takes it is offered. */
export const BookTooLarge: Story = {
  args: {
    bookBacklog: [
      bookRow("b5", "Gravity's Rainbow (illustrated)", {
        byteSize: 72 * MB,
        pushState: "rejected",
        lastError: ERR_SYNC_FILE_TOO_LARGE,
      }),
    ],
  },
};

/** A book larger than any plan takes: no offer, the row says it stays here. */
export const BookTooLargeForEveryPlan: Story = {
  args: {
    bookBacklog: [
      bookRow("b3", "The Annals of the Former World", {
        byteSize: 340 * MB,
        pushState: "rejected",
        lastError: "blob exceeds 52428800 bytes",
      }),
    ],
  },
};

/** Offline: the account never answered, so a full library is said without an offer. */
export const StorageFullOffline: Story = {
  args: { ...StorageFull.args, accountInfo: null },
};

/** Connected through a plugin transport: one pointer row to the plugin page. */
export const ConnectedViaTransport: Story = {
  args: {
    accountInfo: null,
    sync: inertSync({ ...viaWebdav, transports: [webdavTransport] }),
  },
};

/** The transport's plugin is off or gone: the row leads to the Account page to disconnect. */
export const TransportPluginUnavailable: Story = {
  args: { accountInfo: null, sync: inertSync(viaWebdav) },
};
