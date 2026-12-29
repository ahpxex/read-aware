import type { Meta, StoryObj } from "@storybook/react-vite";
import { AppError, ERR_DB_LOCKED } from "@read-aware/core";
import { SyncProgressDetail } from "./SyncProgressDetail";
import {
  backlog,
  downloadingBook,
  failed,
  failedWithoutMessage,
  idle,
  neverSynced,
  pulling,
  pushing,
  sendingBetweenFiles,
  singleBlobNoTotals,
  snapshot,
  unauthenticated,
  uploadingBook,
  waitingForServer,
} from "./sync.fixtures";

/**
 * The sync facts as a quiet metadata strip, in the header chip's popover.
 * Editorial restraint is the point: an item renders only when it has
 * something to say, so many of these stories are about what is *absent*.
 *
 * A thin bar tracks the cycle only while the denominators are honest — the
 * pull phase stays textual, because its total is unknowable.
 */
const meta = {
  title: "Interface/Sync/SyncProgressDetail",
  component: SyncProgressDetail,
  parameters: { layout: "padded" },
  args: { status: pulling, backlog: null },
  decorators: [
    (Story) => (
      <div className="w-72 rounded-surface border border-border bg-surface p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SyncProgressDetail>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Pulling: a count, a spinning ring, and deliberately no bar. */
export const Pulling: Story = {};

/** Pushing, where the outbox size gives an honest fraction — so a bar appears. */
export const Pushing: Story = {
  args: { status: pushing },
};

/** A long queue, between two batches of files: the bar stays with the files. */
export const BetweenFiles: Story = {
  args: { status: sendingBetweenFiles },
};

/** The server took no more for now: when the sync goes on by itself. */
export const WaitingForServer: Story = {
  args: { status: waitingForServer, backlog: { events: 12, blobs: 82 } },
};

/** Uploading a book, with its title resolved by the caller. */
export const UploadingBook: Story = {
  args: { status: uploadingBook, movingTitle: "Pale Fire" },
};

/** Downloading a book from another device. */
export const DownloadingBook: Story = {
  args: { status: downloadingBook, movingTitle: "The Sea, The Sea" },
};

/**
 * A file is moving but its title didn't resolve (an id this device has never
 * seen). The line is dropped rather than printing a raw blob key.
 */
export const MovingBookWithoutTitle: Story = {
  args: { status: uploadingBook, movingTitle: null },
};

/** A lazy fetch outside a cycle: part counters alone still make a fraction. */
export const SingleFileWithoutCycleTotals: Story = {
  args: { status: singleBlobNoTotals, movingTitle: "The Annals of the Former World" },
};

/** Work still owed to the remote, polled while the popover is open. */
export const WithBacklog: Story = {
  args: { status: pushing, backlog },
};

/** Counts the store could not read are said, not dropped as an empty outbox. */
export const BacklogUnreadable: Story = {
  args: { status: idle, backlogError: new AppError(ERR_DB_LOCKED, "database is locked") },
};

/** Settled under an open popover: the last sync time and what the cycle moved. */
export const Finished: Story = {
  args: { status: idle },
};

/** Connected but never synced — "not synced yet", not a blank line. */
export const NeverSynced: Story = {
  args: { status: neverSynced },
};

/** An empty outbox says nothing at all — no "0 waiting" line. */
export const EmptyBacklogIsSilent: Story = {
  args: { status: idle, backlog: { events: 0, blobs: 0 } },
};

/** A cycle that moved nothing is likewise not worth a line. */
export const AllZeroLastCycleIsSilent: Story = {
  args: { status: snapshot({ lastCycle: { pulled: 0, pushed: 0, blobs: 0 } }) },
};

/** A failure, worded for the reader from its stable code. */
export const Failed: Story = {
  args: { status: failed },
};

/** A failure with no code — the generic wording stands in. */
export const FailedWithoutMessage: Story = {
  args: { status: failedWithoutMessage },
};

/** The session was rejected: worded as sign-in rather than error. */
export const Unauthenticated: Story = {
  args: { status: unauthenticated },
};

/** Everything at once: a running upload, a backlog, and a book in flight. */
export const Crowded: Story = {
  args: { status: uploadingBook, backlog, movingTitle: "Pale Fire" },
};
