import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";
import { Tooltip } from "./Tooltip";
import { Button } from "./Button";

const meta = {
  title: "Design System/Components/Tooltip",
  component: Tooltip,
  argTypes: {
    side: { control: "select", options: ["top", "bottom", "left", "right"] },
  },
  decorators: [
    (Story) => (
      <div className="flex min-h-32 items-center justify-center">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Tooltip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Top: Story = {
  args: {
    content: "Add to shelf",
    side: "top",
    children: <Button>Hover me</Button>,
  },
};

export const Bottom: Story = {
  args: {
    content: "Remove item",
    side: "bottom",
    children: <Button>Hover me</Button>,
  },
};

/** The mouse waits a moment for the label; the keyboard's focus shows it at once. */
export const MouseAndKeyboard: Story = {
  args: Top.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const label = canvas.getByRole("tooltip");
    const trigger = canvas.getByRole("button");
    await userEvent.hover(trigger);
    await waitFor(() => expect(label).toHaveStyle({ opacity: "1" }), { timeout: 3000 });
    await userEvent.unhover(trigger);
    await waitFor(() => expect(label).toHaveStyle({ opacity: "0" }));
    await userEvent.tab();
    await expect(trigger).toHaveFocus();
    await waitFor(() => expect(label).toHaveStyle({ opacity: "1" }));
    await userEvent.tab();
    await waitFor(() => expect(label).toHaveStyle({ opacity: "0" }));
  },
};

/**
 * A tap never shows the label: touch does not end its hover, so the label would
 * stay over whatever the tap opened, on any screen that reports a fine pointer.
 */
export const Touch: Story = {
  args: Top.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const trigger = canvas.getByRole("button");
    await fireEvent.pointerOver(trigger, { pointerType: "touch" });
    await fireEvent.pointerEnter(trigger, { pointerType: "touch" });
    await fireEvent.pointerDown(trigger, { pointerType: "touch" });
    // Longer than the label's delay for a mouse.
    await new Promise((resolve) => setTimeout(resolve, 900));
    await expect(canvas.getByRole("tooltip")).toHaveStyle({ opacity: "0" });
  },
};
