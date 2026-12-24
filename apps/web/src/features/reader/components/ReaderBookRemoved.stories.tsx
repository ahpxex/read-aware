import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { ReaderBookRemoved } from "./ReaderBookRemoved";

/**
 * The open book was removed — on another device, as a sync brought it — and
 * the reader goes on showing it. The notice floats over the page until the
 * reader keeps the book (it comes back on every device) or closes it (it
 * stays removed); highlights, notes and bookmarks wait on that choice.
 */
const meta = {
  title: "Interface/Reader/ReaderBookRemoved",
  component: ReaderBookRemoved,
  parameters: { layout: "centered" },
  args: { removedElsewhere: true, keeping: false, failure: null, onKeep: () => {} },
} satisfies Meta<typeof ReaderBookRemoved>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Another device removed it: keep it here, or close it and let it go. */
export const RemovedElsewhere: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("group", { name: "Removed on another device" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Keep on this device" })).toBeEnabled();
  },
};

/** Removed from this device's own library (the `ra` CLI, while the app was reading it). */
export const RemovedHere: Story = { args: { removedElsewhere: false } };

/** Keeping it: the action waits for the store. */
export const Keeping: Story = {
  args: { keeping: true },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("button", { name: "Keep on this device" })).toBeDisabled();
  },
};

/** Keeping failed in a way pressing it again cannot fix: the reason takes the action's place. */
export const KeepFailed: Story = {
  args: {
    failure: "ReadAware had a problem reading or saving your library.",
  },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole("button", { name: "Keep on this device" })).toBeNull();
  },
};
