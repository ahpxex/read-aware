import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState, type ComponentProps } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import type { Destination } from "@/features/menus";
import { CORE_DESTINATIONS } from "@/features/menus";
import { BottomNavigation } from "./BottomNavigation";

const LABELS = { library: "Library", agent: "Agent", annotations: "Notes", stats: "Reading stats" };

const pages: Destination[] = CORE_DESTINATIONS.map((core) => ({
  id: core.id,
  topNav: core.topNav,
  label: LABELS[core.labelKey],
  icon: (size, active) => <core.Icon size={size} weight={active ? "fill" : "regular"} aria-hidden="true" />,
  core,
  enabled: true,
}));
const pluginPage = (name: string, enabled = true): Destination => ({
  ...pages[2]!,
  id: `plugin:${name}`,
  topNav: `plugin:${name}`,
  label: name,
  core: undefined,
  enabled,
});

/** The bar following the page it leads to. */
function Bar(props: ComponentProps<typeof BottomNavigation>) {
  const [page, setPage] = useState(props.activeTopNav);
  return <BottomNavigation {...props} activeTopNav={page} onNavigate={setPage} />;
}

/**
 * A phone's primary navigation at the bottom of the screen. Its place can be
 * changed to the header (Settings → Customize). Selecting books, and the
 * on-screen keyboard, take its place while they last.
 */
const meta = {
  title: "Interface/Navigation/BottomNavigation",
  component: BottomNavigation,
  args: {
    destinations: pages.slice(0, 3),
    activeTopNav: "shelf",
    shown: true,
    keyboardOpen: false,
    onNavigate: () => {},
  },
  decorators: [
    (Story) => (
      <div className="w-[22rem]">
        <Story />
      </div>
    ),
  ],
  render: (args) => <Bar {...args} />,
} satisfies Meta<typeof BottomNavigation>;

export default meta;
type Story = StoryObj<typeof meta>;

const labels = (canvasElement: HTMLElement) =>
  within(canvasElement)
    .getAllByRole("button")
    .map((button) => button.textContent);

export const Default: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: "Library" })).toHaveAttribute("aria-current", "page");
    await userEvent.click(canvas.getByRole("button", { name: "Notes" }));
    await expect(canvas.getByRole("button", { name: "Notes" })).toHaveAttribute("aria-current", "page");
    await expect(canvas.getByRole("button", { name: "Library" })).not.toHaveAttribute("aria-current");
  },
};

/** Five are as many as it holds; a longer name is cut short, and the rest are in the header's More menu. */
export const MoreThanItHolds: Story = {
  args: {
    destinations: [...pages, pluginPage("Vocabulary notebook"), pluginPage("Feeds")],
    activeTopNav: "plugin:Feeds",
  },
  play: async ({ canvasElement }) => {
    await expect(labels(canvasElement)).toEqual(["Library", "Agent", "Notes", "Reading stats", "Feeds"]);
    const widths = within(canvasElement)
      .getAllByRole("button")
      .map((button) => Math.round(button.getBoundingClientRect().width));
    await expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
  },
};

/** A plugin page its plugin turned off: in its place, not available. */
export const PluginPageOff: Story = {
  args: { destinations: [...pages.slice(0, 3), pluginPage("Feeds", false)] },
};

/** While books are selected the bar folds away, out of reach, and leaves its room to the page. */
export const PutAway: Story = {
  args: { shown: false },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole("navigation")).toBeNull();
    const bar = canvasElement.querySelector("nav")!.closest("[inert]")!;
    await waitFor(() => expect(bar.getBoundingClientRect().height).toBeLessThan(1));
  },
};
