import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRef, useState } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { TitleButton } from "@read-aware/ui";
import type { ThreadSummary } from "@read-aware/core";
import { describeError } from "@/i18n";
import { ThreadsPaletteView, type ThreadsPaletteViewProps } from "./ThreadsPaletteView";

/** A fixed clock, so the date groups are stable: Monday 16 November 2026, 09:00 local. */
const now = new Date(2026, 10, 16, 9).getTime();
const hoursAgo = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString();

const threads: ThreadSummary[] = [
  {
    id: "thread-1",
    title: "近一个月的阅读时长",
    preview: "我最近一个月大概读了多少时间？读得最多的是哪本书？",
    updatedAt: hoursAgo(1),
  },
  { id: "thread-2", title: "Find a photo of the Millau Viaduct and describe it in one line", updatedAt: hoursAgo(3) },
  { id: "thread-3", title: "非洲长啥样", updatedAt: daysAgo(1) },
  { id: "thread-4", title: "Which of my novels are about memory?", updatedAt: daysAgo(4) },
  { id: "thread-5", title: "Sort the novels on my shelf into lists by genre", updatedAt: daysAgo(12) },
  { id: "thread-6", title: "Summarise what I highlighted in Pale Fire", updatedAt: daysAgo(45) },
  { id: "thread-7", title: "", updatedAt: daysAgo(80) },
];

/** The palette as the Agent page drives it: the list and the open thread live outside. */
function Interactive(props: Partial<ThreadsPaletteViewProps>) {
  const [list, setList] = useState(props.threads ?? threads);
  const [active, setActive] = useState(props.activeThreadId ?? "thread-1");
  return (
    <ThreadsPaletteView
      open
      onClose={() => {}}
      isLoading={false}
      loadFailure={null}
      onRetry={() => {}}
      now={now}
      {...props}
      threads={list}
      activeThreadId={active}
      onSelect={setActive}
      onDelete={(id) => setList((current) => current.filter((thread) => thread.id !== id))}
    />
  );
}

/**
 * The Agent page's thread switcher, opened from the header's Threads button:
 * the same palette as ⌘K. The search has focus, ↑/↓ move the highlight and
 * Enter opens; threads are grouped by when each was last active, each with
 * its time, the open one checked. Shift+Delete deletes the highlighted
 * thread; a control at a row's end on hover or while the row is highlighted
 * does the same by pointer.
 */
const meta = {
  title: "Interface/Agent/ThreadsPalette",
  component: Interactive,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof Interactive>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Today, yesterday, the previous week and month, then by month. A titled
 * thread shows its generated title (the first one here); the rest show their
 * first message until they have one, and a thread with neither reads "New
 * conversation".
 */
export const Grouped: Story = {};

/** Typing filters titles and first messages; ↓ moves the highlight and Enter opens the highlighted thread. */
export const SearchAndKeyboard: Story = {
  play: async () => {
    const page = within(document.body);
    const field = await page.findByRole("combobox", { name: "Search conversations" });
    await waitFor(() => expect(field).toHaveFocus());
    await userEvent.type(field, "novels");
    await expect(page.queryByText("非洲长啥样")).toBeNull();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(page.getByRole("option", { name: /Sort the novels/ })).toHaveAttribute("aria-current", "true"),
    );
  },
};

/** A titled thread is still found by the reader's own first words. */
export const SearchByFirstMessage: Story = {
  play: async () => {
    const page = within(document.body);
    const field = await page.findByRole("combobox", { name: "Search conversations" });
    await userEvent.type(field, "读得最多");
    await expect(page.getByRole("option", { name: /近一个月的阅读时长/ })).toBeVisible();
  },
};

/**
 * The search is a combobox whose highlighted thread is its active
 * descendant; Shift+Delete deletes that thread and the palette stays open.
 */
export const DeleteFromKeyboard: Story = {
  play: async () => {
    const page = within(document.body);
    const field = await page.findByRole("combobox", { name: "Search conversations" });
    await waitFor(() => expect(field).toHaveFocus());
    await userEvent.keyboard("{ArrowDown}");
    const highlighted = page.getByRole("option", { name: /Millau Viaduct/ });
    await expect(highlighted).toHaveAttribute("aria-selected", "true");
    await expect(field).toHaveAttribute("aria-activedescendant", highlighted.id);
    await userEvent.keyboard("{Shift>}{Delete}{/Shift}");
    await waitFor(() => expect(page.queryByRole("option", { name: /Millau Viaduct/ })).toBeNull());
    await expect(field).toHaveFocus();
    await expect(page.getAllByRole("option")).toHaveLength(threads.length - 1);
  },
};

/** No stored thread yet. */
export const Empty: Story = {
  args: { threads: [] },
};

/** The first read. */
export const Loading: Story = {
  args: { threads: [], isLoading: true },
};

/** The list could not be read: an error with a retry, never an empty list. */
export const Failed: Story = {
  args: { threads: [], loadFailure: { ...describeError(new Error("fixture")), retryable: true } },
};

function UnderTitle() {
  const titleRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <div className="h-dvh bg-[var(--ra-main-surface-color)] px-6 pt-2">
      <TitleButton ref={titleRef} open={open} onClick={() => setOpen(true)}>
        近一个月的阅读时长
      </TitleButton>
      {open && <Interactive titleRef={titleRef} onClose={() => setOpen(false)} />}
    </div>
  );
}

/**
 * On a phone the list drops from the open conversation's title, dressed as
 * the lists the shelf's and the notes' titles open. The search is there to be
 * tapped; the page behind stays as it is.
 */
export const FromThePhoneTitle: Story = {
  globals: { viewport: { value: "mobile1", isRotated: false } },
  render: () => <UnderTitle />,
  play: async ({ canvasElement }) => {
    const title = within(canvasElement).getByRole("button");
    await userEvent.click(title);
    const list = await within(document.body).findByRole("dialog", { name: "Search conversations" });
    const [from, box] = [title.getBoundingClientRect(), list.getBoundingClientRect()];
    await expect(box.left).toBe(from.left);
    await expect(box.right).toBeLessThanOrEqual(window.innerWidth - from.left);
    await expect(within(list).getByRole("combobox")).not.toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect(within(document.body).queryByRole("dialog")).toBeNull();
  },
};
