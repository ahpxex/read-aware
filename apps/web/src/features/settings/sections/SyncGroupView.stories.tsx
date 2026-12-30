import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import type { AccountDevice } from "@read-aware/core";
import {
  AppError,
  ERR_DB_LOCKED,
  ERR_SYNC_FILE_TOO_LARGE,
  ERR_SYNC_MISDIRECTED,
  ERR_SYNC_PASSPHRASE,
  ERR_SYNC_QUOTA,
  ERR_SYNC_RECORD_QUOTA,
  ERR_SYNC_NETWORK,
} from "@read-aware/core";
import {
  accountInfo,
  backlog,
  bookRow,
  idle,
  LAST_SYNC,
  pulling,
  snapshot,
  unauthenticated,
  uploadingBook,
  viaWebdav,
  webdavTransport,
} from "@/features/sync/components/sync.fixtures";
import { ScrollArea } from "@read-aware/ui";
import { libraryBooksAtom, type LibraryBook } from "@/features/library";
import { seed, withAtoms } from "@/story-support/atoms";
import { inertSync } from "@/story-support/sync-connection";
import { SyncGroupView } from "./SyncGroupView";

const MB = 1024 * 1024;
const TITLES = [
  "Pale Fire",
  "The Sea, The Sea",
  "Tractatus Logico-Philosophicus",
  "The Left Hand of Darkness",
  "Kindred",
  "聊斋志异",
  "The Annals of the Former World",
  "Invisible Cities",
  "红楼梦",
  "An Inquiry into the Nature and Causes of the Wealth of Nations",
];

const HOUR = 60 * 60_000;
/** The clock of these stories: a few minutes after the last sync. */
const NOW = LAST_SYNC + 5 * 60_000;

const device = (id: string, name: string, hoursAgo: number): AccountDevice => ({
  id,
  name,
  platform: "ios",
  createdAt: new Date(NOW - 2_000 * HOUR).toISOString(),
  lastSeenAt: new Date(NOW - hoursAgo * HOUR).toISOString(),
  current: false,
});
const devices = [device("d1", "iPhone", 0.2), device("d2", "iPad", 75)];

const queue = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    bookRow(`q${index}`, TITLES[index % TITLES.length]!, { byteSize: ((index * 7) % 23) * MB + 2 * MB }),
  );

const FILLS = ["7c2d12", "1c1917", "14532d", "44403c", "1e3a5f", "78716c", "713f12", "292524"];

/** The shelf behind the queue: most books with a cover, every seventh without. */
const library = queue(128).map(
  (row, index): LibraryBook => ({
    id: row.bookId,
    title: row.title,
    author: "",
    format: "epub",
    fileName: `${row.bookId}.epub`,
    mimeType: "application/epub+zip",
    fileSize: row.byteSize ?? 0,
    coverUrl:
      index % 7 === 6
        ? null
        : `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='240' height='360'%3E%3Crect width='240' height='360' fill='%23${FILLS[index % FILLS.length]}'/%3E%3C/svg%3E`,
    coverStatus: "none",
    coverBlobKey: null,
    coverLocal: false,
    fileLocal: true,
    annotationCount: 0,
    coverVersion: null,
    createdAt: "2026-01-02T09:00:00.000Z",
    updatedAt: "2026-06-28T19:00:00.000Z",
    lastOpenedAt: null,
    progressPercent: 0,
    readingStatus: "unread",
    progress: null,
    starred: false,
  }),
);

/** The first book of the queue going up, 3 of its 8 parts sent. */
const uploadingFirst = snapshot({
  ...uploadingBook,
  progress: { ...uploadingBook.progress!, blobKey: "bookfile:q0" },
});

/**
 * The Sync group of Data & Sync: the mechanics of syncing. Where sync stands in
 * one sentence, the books on their way up by their covers, what the reader has
 * on the other devices meanwhile — and, only when a limit is why books wait,
 * the plan that would make room. The account itself (who, which plan, signing
 * out) is the Account page, which this group points to.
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
    backlog: { events: 0, blobs: 0 },
    bookBacklog: [],
    movingBookTitle: null,
    onSyncNow: () => {},
    onOpenAccount: () => {},
    onOpenTransportSettings: () => {},
    purchaseChannel: "web",
    purchaseBusy: false,
    onCheckout: () => {},
    onOpenPortal: () => {},
    devices,
    now: NOW,
    sync: inertSync(),
  },
  decorators: [
    withAtoms(seed(libraryBooksAtom, library)),
    (Story) => (
      <div className="mx-auto max-w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SyncGroupView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Everything is across: what that means, and what the other devices have. */
export const Connected: Story = {};

/** The account has no other device yet: the next step is to have one. */
export const OnlyDevice: Story = { args: { devices: [] } };

/** Not signed in: the group says sync is off and leads to the Account page. */
export const Disconnected: Story = {
  args: { accountInfo: null, sync: inertSync({ connected: false, profile: null }) },
};

/** The web build, which has no store and no sync at all. */
export const Unsupported: Story = {
  args: { supported: false },
};

/** Books going up: their covers fill with color as they do. */
export const Uploading: Story = {
  args: { status: uploadingFirst, bookBacklog: queue(9), backlog: { events: 0, blobs: 9 } },
};

/** A first sync of a large library: two rows of covers, the rest when asked for. */
export const UploadingMany: Story = {
  args: { status: uploadingFirst, bookBacklog: queue(1240), backlog: { events: 0, blobs: 1240 } },
};

/** The settings page a long list unfolds in: it scrolls, and only the books in view are mounted. */
const inPage: Decorator = (Story) => (
  <ScrollArea className="-mx-1 h-[32rem] px-1">
    <Story />
  </ScrollArea>
);

/** The whole queue, unfolded in the same grid from its last place, and folded again. */
export const UploadingManyUnfolded: Story = {
  ...UploadingMany,
  decorators: [inPage],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const covers = canvas.getByRole("list", { name: "Books being uploaded" });
    const first = within(covers).getAllByRole("button")[0];
    canvas.getByRole("button", { name: /^1,\d+ more$/ }).focus();
    await userEvent.keyboard("{Enter}");
    const fold = await canvas.findByRole("button", { name: "Show fewer" });
    await expect(fold).toHaveFocus();
    await expect(fold).toBeVisible();
    // The covers in sight are the ones that were there, with more after them.
    await expect(within(covers).getAllByRole("button")[0]).toBe(first);
    await waitFor(() => expect(within(covers).getAllByRole("listitem").length).toBeGreaterThan(30));
    await expect(within(covers).getAllByRole("listitem").length).toBeLessThan(400);

    await userEvent.keyboard("{Enter}");
    await expect(await canvas.findByRole("button", { name: /^1,\d+ more$/ })).toHaveFocus();
    await userEvent.click(canvas.getByRole("button", { name: /^1,\d+ more$/ }));
  },
};

/** A sync without books, long enough to speak of. */
export const Syncing: Story = {
  args: { status: pulling },
};

/** Changes, but no book, wait to be sent. */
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

type PlayContext = { canvasElement: HTMLElement };

/** The one control: Try now where trying again can pass, else the fix, or none. */
async function statusOffers({ canvasElement }: PlayContext, offer: "Try now" | "See plan" | "Open Account" | null) {
  const canvas = within(canvasElement);
  for (const name of ["Sync now", "Try now", "See plan", "Open Account"] as const) {
    const button = canvas.queryByRole("button", { name });
    await (name === offer ? expect(button).toBeVisible() : expect(button).not.toBeInTheDocument());
  }
}

/**
 * The relay is down with books still to upload: how many, that it goes on by
 * itself, and what the other devices lack meanwhile.
 */
export const ServerUnavailable: Story = {
  args: {
    status: snapshot({ state: "error", lastErrorCode: ERR_SYNC_NETWORK, retryAt: LAST_SYNC + 151 * 60_000 }),
    bookBacklog: queue(12),
    backlog: { events: 4, blobs: 12 },
  },
  play: (context) => statusOffers(context, "Try now"),
};

/**
 * Synced reading data at its fair-use limit. Syncing again can't make room, so
 * the page leads to the plan in place of Sync now.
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

/** The session ended: Sync now would fail, so the page leads to the Account page. */
export const SessionRejected: Story = {
  args: { status: unauthenticated },
};

/** Books on their way up, one that failed before, and one whose file another device has. */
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
 * The library space is full: what still works first, the books that did not fit
 * by name, and the plan with more room right under them.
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

/** The same on iPhone and iPad: the plan comes from the App Store. */
export const StorageFullAppStore: Story = {
  args: { ...StorageFull.args, purchaseChannel: "app-store" },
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

/** A book larger than any plan takes: no offer, the book says it stays here. */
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

/** A shelf of books that did not fit: the first few, and the rest behind a count. */
export const StorageFullManyBooks: Story = {
  args: {
    ...StorageFull.args,
    bookBacklog: queue(40).map((row) => ({ ...row, pushState: "rejected", lastError: ERR_SYNC_QUOTA })),
  },
};

/** All of them, each with its reason, under the first few. */
export const StorageFullManyBooksUnfolded: Story = {
  ...StorageFullManyBooks,
  decorators: [inPage],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "35 more" }));
    await expect(await canvas.findByRole("button", { name: "Show fewer" })).toBeVisible();
    const books = canvas.getByRole("list", { name: "Books not synced" });
    await waitFor(() => expect(within(books).getAllByRole("listitem").length).toBeGreaterThan(8));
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
