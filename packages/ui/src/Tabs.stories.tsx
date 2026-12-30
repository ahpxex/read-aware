import type { Meta, StoryObj } from "@storybook/react-vite";
import { Tabs } from "./Tabs";

const sampleItems = [
  { label: "Overview", content: <p className="text-sm text-fg-muted">General information about the item.</p> },
  { label: "Notes", content: <p className="text-sm text-fg-muted">Your personal annotations and highlights.</p> },
  { label: "Context", content: <p className="text-sm text-fg-muted">AI-generated context and related material.</p> },
];

const meta = {
  title: "Design System/Components/Tabs",
  component: Tabs,
  argTypes: {
    variant: { control: "select", options: ["underline", "pill", "plain"] },
  },
} satisfies Meta<typeof Tabs>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Underline: Story = {
  args: { items: sampleItems, variant: "underline" },
};

export const Pill: Story = {
  args: { items: sampleItems, variant: "pill" },
};

export const DefaultSecondTab: Story = {
  args: { items: sampleItems, defaultIndex: 1 },
};

/** Two lists of one page: words over the content, with no line under them, and room for a search field at the end. */
export const Plain: Story = {
  args: {
    items: sampleItems,
    variant: "plain",
    trailing: <span className="text-caption text-fg-subtle">3 notes</span>,
  },
};
