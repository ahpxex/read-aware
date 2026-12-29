import type { Meta, StoryObj } from "@storybook/react-vite";
import { Heading } from "./Heading";

const meta = {
  title: "Design System/Components/Typography/Heading",
  component: Heading,
  argTypes: {
    size: { control: "select", options: ["lg", "2xl", "3xl"] },
    as: { control: "select", options: ["h1", "h2", "h3", "h4", "p"] },
  },
} satisfies Meta<typeof Heading>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { children: "Page title" },
};

export const SizeLg: Story = { args: { size: "lg", children: "Section heading" } };
export const Size2xl: Story = { args: { size: "2xl", children: "Page title" } };
export const Size3xl: Story = { args: { size: "3xl", children: "A screen's one title" } };
