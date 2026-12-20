import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { useState } from "react";
import { AccountSecurityGroupView, type AccountSecurityGroupViewProps } from "./AccountSecurityGroupView";

const KEY = "1H8ZQ-4M2KD-T7XWB-9C3NF-R6V0J-YP5SE-2GA1K-8DMXT-QW4BN-6HZR3-C9F27";

/**
 * The Account page's security group: end-to-end encryption, the recovery kit
 * and the recovery key.
 *
 * Keeping the kit is the one thing here a reader should act on, so a kit
 * nobody has kept gets the page's primary button; once kept, on this device
 * or any other, the row says when and offers to save it again. The key
 * itself stays hidden until asked for — anyone who sees it can read the
 * synced library.
 */
const meta = {
  title: "Interface/Settings/AccountSecurityGroup",
  component: AccountSecurityGroupView,
  parameters: { layout: "padded" },
  args: {
    kept: null,
    saving: false,
    revealedKey: null,
    onSave: () => {},
    onCopy: () => {},
    onReveal: () => {},
    onHide: () => {},
  },
  decorators: [
    (Story) => (
      <div className="max-w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AccountSecurityGroupView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** No device has kept the kit yet: saving it is the primary action. */
export const KitNotSaved: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: "Save recovery kit…" })).toBeVisible();
    await expect(canvas.queryByText(KEY)).not.toBeInTheDocument();
  },
};

/** The kit file was saved — on this device or another one on the account. */
export const KitSaved: Story = {
  args: { kept: { at: "2026-12-20T09:30:00.000Z", via: "file" } },
};

/** The key was copied (into a password manager) rather than saved as a file. */
export const KeyCopied: Story = {
  args: { kept: { at: "2026-12-18T21:05:00.000Z", via: "copy" } },
};

/** The save panel is open: the button waits for it. */
export const Saving: Story = {
  args: { saving: true },
};

/** Showing the key is its own action, and so is hiding it again. */
export const KeyShown: Story = {
  args: { kept: { at: "2026-12-20T09:30:00.000Z", via: "file" } },
  render: function KeyShownStory(args: AccountSecurityGroupViewProps) {
    const [revealed, setRevealed] = useState<string | null>(null);
    return (
      <AccountSecurityGroupView
        {...args}
        revealedKey={revealed}
        onReveal={() => setRevealed(KEY)}
        onHide={() => setRevealed(null)}
      />
    );
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByText(KEY)).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Show" }));
    await expect(canvas.getByText(KEY)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Hide" }));
    await expect(canvas.queryByText(KEY)).not.toBeInTheDocument();
  },
};
