import type { Meta, StoryObj } from "@storybook/react-vite";
import { SyncActivityMark } from "./SyncActivityMark";

/**
 * The mark of a running sync, in the header chip and its popover. It fills
 * when the share done is known and spins when it is not. With motion reduced
 * (Settings → Appearance, e-ink, or the system setting) the spinning arc
 * gives way to still sync arrows, so a frozen arc never reads as a quarter done.
 */
const meta = {
  title: "Interface/Sync/SyncActivityMark",
  component: SyncActivityMark,
  parameters: { layout: "centered" },
  args: { fraction: null },
  decorators: [
    (Story) => (
      <span className="inline-flex text-fg-muted">
        <Story />
      </span>
    ),
  ],
} satisfies Meta<typeof SyncActivityMark>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The share done is unknown (receiving changes): the ring spins. */
export const Indeterminate: Story = {};

/** The share done is known (sending changes, uploading files): the ring fills. */
export const Determinate: Story = {
  args: { fraction: 0.63 },
};

/** Motion reduced, share unknown: still arrows instead of a frozen arc. */
export const ReducedMotion: Story = {
  decorators: [
    (Story) => (
      <span data-motion="reduced" className="inline-flex">
        <Story />
      </span>
    ),
  ],
};
