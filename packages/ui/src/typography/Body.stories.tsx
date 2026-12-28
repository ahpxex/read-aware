import type { Meta, StoryObj } from "@storybook/react-vite";
import { Body } from "./Body";

const meta = {
  title: "Design System/Components/Typography/Body",
  component: Body,
  argTypes: {
    size: { control: "select", options: ["sm", "base", "lg"] },
    as: { control: "select", options: ["p", "span", "div"] },
  },
} satisfies Meta<typeof Body>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    children:
      "The layout stays quiet so the collection can breathe. Titles, sequence, and open margins do the work without decorative chrome competing for attention.",
  },
};

/** Notes, empty lists and dialogs: small text that may run over to a second line. */
export const Small: Story = {
  args: {
    size: "sm",
    className: "max-w-80 text-fg-muted",
    children: "No highlights or notes yet. Select text while reading to mark it.",
  },
};

export const Large: Story = {
  args: {
    size: "lg",
    children: "Supporting material sits in a calm, editorial frame. The emphasis stays on comprehension.",
  },
};
