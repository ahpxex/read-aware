import type { Meta, StoryObj } from "@storybook/react-vite";
import { TitleButton } from "./TitleButton";

const meta = {
  title: "Design System/Components/TitleButton",
  component: TitleButton,
  args: { open: false, children: "What Ivan believes" },
} satisfies Meta<typeof TitleButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};

export const Open: Story = { args: { open: true } };

/** Cut short to the room it has; the caret stays. */
export const LongTitle: Story = {
  args: { children: "What Ivan believes about God and why he returns his ticket" },
  decorators: [
    (Story) => (
      <div className="w-64">
        <Story />
      </div>
    ),
  ],
};
