import type { Meta, StoryObj } from "@storybook/react-vite";
import { Books } from "@phosphor-icons/react";
import { NavItem } from "./NavItem";

const meta = {
  title: "Design System/Components/NavItem",
  component: NavItem,
} satisfies Meta<typeof NavItem>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { children: "Shelf" },
};

export const Active: Story = {
  args: { active: true, children: "Shelf" },
};

export const Inactive: Story = {
  args: { active: false, children: "Context" },
};

/** In a bar of destinations: the icon over the label, filling its slot. */
export const WithIcon: Story = {
  args: { active: true, icon: <Books size={22} weight="fill" aria-hidden="true" />, children: "Library" },
  decorators: [
    (Story) => (
      <div className="h-13 w-24">
        <Story />
      </div>
    ),
  ],
};

export const Disabled: Story = {
  args: { disabled: true, children: "Feeds" },
};
