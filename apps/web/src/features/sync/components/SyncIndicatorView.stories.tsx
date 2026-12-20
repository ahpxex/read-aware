import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { SyncIndicatorView } from "./SyncIndicatorView";
import {
  backlog,
  downloadingBook,
  failed,
  idle,
  pulling,
  pushing,
  singleBlobNoTotals,
  snapshot,
  uploadingBook,
} from "./sync.fixtures";

/**
 * The header's sync chip.
 *
 * In the app it shows only while a cycle has run long enough to notice — the
 * near-instant doorbell cycles never reach the screen, and idle, failed and
 * disconnected say nothing in the header at all. That policy lives in the
 * container; this view renders whatever it is handed, which is what makes the
 * running states reviewable here.
 *
 * The ring fills when the cycle's share done is honest (sending changes,
 * uploading files) and spins otherwise; with motion reduced, an unknown
 * share shows still sync arrows instead of a frozen arc.
 */
const meta = {
  title: "Interface/Sync/SyncIndicator",
  component: SyncIndicatorView,
  parameters: { layout: "centered" },
  args: {
    status: pulling,
    backlog: null,
    open: false,
    onOpenChange: () => {},
    onOpenSettings: () => {},
  },
  decorators: [
    (Story) => (
      <div className="flex w-[26rem] items-center rounded-surface border border-border bg-surface px-3 py-2">
        <Story />
        <span className="ml-auto text-sm text-fg-subtle">Library</span>
      </div>
    ),
  ],
} satisfies Meta<typeof SyncIndicatorView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Receiving changes: the relay never says how many remain, so the ring spins. */
export const Syncing: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("button", { name: "Syncing…" })).toBeVisible();
  },
};

/** Sending changes, where the outbox size makes an honest fraction: the ring fills. */
export const SendingChanges: Story = {
  args: { status: pushing },
};

/** Uploading files, counted through the pass's queue. */
export const UploadingFiles: Story = {
  args: { status: uploadingBook },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("button", { name: "Uploading 2 of 3" })).toBeVisible();
  },
};

/** A book's file coming down from another device. */
export const Downloading: Story = {
  args: { status: downloadingBook },
};

/** A lazy download with no cycle around it: still just "downloading", no stale count. */
export const DownloadingOutsideACycle: Story = {
  args: { status: singleBlobNoTotals },
};

/** The popover, opened on a click: the phase with its count, and the way to settings. */
export const DetailOpen: Story = {
  args: { status: pulling, open: true, backlog, onOpenSettings: fn() },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Sync settings" }));
    await expect(args.onOpenSettings).toHaveBeenCalled();
  },
};

/** The popover during a book upload: the title, its parts, and the bar. */
export const DetailOpenUploading: Story = {
  args: { status: uploadingBook, open: true, movingTitle: "Pale Fire", backlog },
};

/** A click on the chip asks for the popover. */
export const OpensOnClick: Story = {
  args: { status: pushing, onOpenChange: fn() },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Syncing…" }));
    await expect(args.onOpenChange).toHaveBeenCalledWith(true);
  },
};

/**
 * The cycle finished while the popover was open: the container keeps the chip
 * mounted for the reader, and the chip says the sync is done instead of
 * still claiming to sync.
 */
export const FinishedWhileOpen: Story = {
  args: { status: idle, open: true },
};

/** The cycle failed while the popover was open: the detail carries the reason. */
export const FailedWhileOpen: Story = {
  args: { status: failed, open: true },
};

/** Before the first progress report of a cycle arrives. */
export const StartingUp: Story = {
  args: { status: snapshot({ state: "syncing", progress: null }) },
};
