import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button, ScrollArea } from "@read-aware/ui";
import { useRef, useState, type ComponentProps } from "react";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";
import type { Destination } from "@/features/menus";
import { CORE_DESTINATIONS } from "@/features/menus";
import { BottomNavigation } from "./BottomNavigation";

const LABELS = { library: "Library", agent: "Agent", annotations: "Notes", stats: "Reading stats" };

const pages: Destination[] = CORE_DESTINATIONS.map((core) => ({
  id: core.id,
  topNav: core.topNav,
  label: LABELS[core.labelKey],
  icon: (size, weight) => <core.Icon size={size} weight={weight} aria-hidden="true" />,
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
    stepsAside: false,
    keyboardOpen: false,
    contentRef: { current: null },
    onNavigate: () => {},
  },
  decorators: [
    (Story) => (
      // Over the end of a page.
      <div className="w-[22rem] pt-24">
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

/** Four are as many as Settings lets it hold; past three, each takes the room its name needs. */
export const Four: Story = {
  args: { destinations: pages },
  play: async ({ canvasElement }) => {
    await expect(labels(canvasElement)).toEqual(["Library", "Agent", "Notes", "Reading stats"]);
    // Each has the room its name needs, and a finger's.
    for (const button of within(canvasElement).getAllByRole("button")) {
      await expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth);
      await expect(button.getBoundingClientRect().width).toBeGreaterThanOrEqual(44);
    }
  },
};

/** A plugin's long name is cut short rather than pushing the others out. */
export const LongName: Story = {
  args: { destinations: [...pages.slice(0, 3), pluginPage("Vocabulary notebook and word lists")] },
  play: async ({ canvasElement }) => {
    const bar = within(canvasElement).getByRole("navigation").getBoundingClientRect();
    for (const button of within(canvasElement).getAllByRole("button")) {
      const { left, right } = button.getBoundingClientRect();
      await expect(left).toBeGreaterThanOrEqual(bar.left);
      await expect(right).toBeLessThanOrEqual(bar.right);
    }
  },
};

/** A plugin page its plugin turned off: in its place, not available. */
export const PluginPageOff: Story = {
  args: { destinations: [...pages.slice(0, 3), pluginPage("Feeds", false)] },
};

/** While books are selected the bar is gone, out of sight and out of reach. */
export const PutAway: Story = {
  args: { shown: false },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole("navigation")).toBeNull();
    const nav = canvasElement.querySelector("nav")!;
    const room = nav.closest("[inert]")!;
    await waitFor(() =>
      expect(nav.getBoundingClientRect().top).toBeGreaterThanOrEqual(room.getBoundingClientRect().bottom - 1),
    );
  },
};

const COVERS = ["First", "Second", "Third"];

/** The bar over the end of a page column, as App lays them out. */
function BarOverPage(props: ComponentProps<typeof BottomNavigation>) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(props.activeTopNav);
  const [books, setBooks] = useState(3);
  return (
    <div className="flex h-96 flex-col">
      <div ref={contentRef} className="flex min-h-0 flex-1 flex-col [--ra-safe-bottom:var(--ra-bottom-nav-height)]">
        <ScrollArea aria-label="Page" className="h-full min-h-0 flex-1">
          {page === "shelf" ? (
            // As tall as the page and shifted while it comes in, as the shelf is.
            <div className="ra-motion-page-enter min-h-full px-6 pt-5 pb-[calc(1rem+var(--ra-safe-bottom))]">
              <Button size="sm" onClick={() => setBooks(18)}>
                Add books
              </Button>
              <ul className="grid grid-cols-3 gap-4">
                {Array.from({ length: books }, (_, index) => (
                  <li key={index} aria-label={COVERS[index]} className="h-32 rounded-mark bg-fg/10" />
                ))}
              </ul>
            </div>
          ) : page === "agent" ? (
            <div className="flex h-full flex-col">
              <ScrollArea aria-label="Conversation" className="min-h-0 flex-1">
                <div className="h-[60rem] px-6 pt-5">A conversation above its message field.</div>
              </ScrollArea>
              <p className="px-6 pt-5 pb-[calc(1.25rem+var(--ra-safe-bottom))]">The message field.</p>
            </div>
          ) : (
            <ScrollArea aria-label="List" className="h-full">
              <div className="h-[60rem] px-6 pt-5">A list that scrolls by itself.</div>
            </ScrollArea>
          )}
        </ScrollArea>
      </div>
      <BottomNavigation
        {...props}
        activeTopNav={page}
        stepsAside={page === "shelf"}
        onNavigate={setPage}
        contentRef={contentRef}
      />
    </div>
  );
}

/**
 * The page and the bar are one surface, as with the header: the line over the
 * bar shows only while something continues under it, whichever element of the
 * page scrolls. Three destinations stand centered below a shelf's three covers.
 */
export const LineOverMore: Story = {
  render: (args) => <BarOverPage {...args} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const nav = canvas.getByRole("navigation");
    const line = (shown: boolean) =>
      waitFor(() =>
        expect(getComputedStyle(nav).borderTopColor === "rgba(0, 0, 0, 0)" ? "hidden" : "shown").toBe(
          shown ? "shown" : "hidden",
        ),
      );
    const scrollToEnd = (name: string) => {
      const scroller = canvas.getByRole("region", { name });
      scroller.scrollTo({ top: scroller.scrollHeight });
    };

    const center = (element: Element) => {
      const { left, width } = element.getBoundingClientRect();
      return left + width / 2;
    };
    const destinations = within(nav).getAllByRole("button");
    for (const [index, name] of COVERS.entries()) {
      const cover = canvas.getByRole("listitem", { name });
      await expect(Math.abs(center(cover) - center(destinations[index]!))).toBeLessThan(1);
    }

    await line(false);
    await userEvent.click(canvas.getByRole("button", { name: "Add books" }));
    await line(true);
    scrollToEnd("Page");
    await line(false);

    await userEvent.click(canvas.getByRole("button", { name: "Notes" }));
    await line(true);
    scrollToEnd("List");
    await line(false);

    await userEvent.click(canvas.getByRole("button", { name: "Agent" }));
    await expect(canvas.getByRole("region", { name: "Conversation" })).toBeVisible();
    await line(false);
  },
};

/** While the shelf is scrolled by hand the bar is out of its way, and back once it rests. The page stays as it is. */
export const AsideWhileScrolling: Story = {
  render: (args) => <BarOverPage {...args} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Add books" }));
    const nav = canvas.getByRole("navigation");
    const page = canvas.getByRole("region", { name: "Page" });
    const size = page.clientHeight;
    const bottom = nav.parentElement!.getBoundingClientRect().bottom;
    const place = () => Math.round(bottom - nav.getBoundingClientRect().bottom);
    const gone = -Math.round(nav.getBoundingClientRect().height);
    await waitFor(() => expect(place()).toBe(0));

    // What moves the page by itself leaves the bar standing.
    page.scrollTop = 40;
    await new Promise((done) => setTimeout(done, 250));
    await expect(place()).toBe(0);

    await fireEvent.wheel(page, { deltaY: 60 });
    page.scrollTop = 100;
    await waitFor(() => expect(place()).toBe(gone), { interval: 16 });
    await expect(page.clientHeight).toBe(size);
    await waitFor(() => expect(place()).toBe(0));
  },
};
