import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRef, useState } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { TextField } from "@read-aware/ui";
import type { TopNav } from "@/state/ui";
import { usePageSwipe } from "../hooks/usePageSwipe";
import { PagePane } from "./PagePane";

const PAGES: TopNav[] = ["shelf", "agent", "annotations"];
const NAMES: Record<string, string> = { shelf: "Library", agent: "Agent", annotations: "Notes" };

/** Three pages on a phone, laid out as App does. */
function Pages({ start }: { start: TopNav }) {
  const track = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(start);
  const { swipe, slidIn } = usePageSwipe(track, { enabled: true, pages: PAGES, current, onNavigate: setCurrent });
  return (
    <div className="flex h-96 w-[22rem] flex-col overflow-hidden">
      <div ref={track} data-testid="track" className="relative min-h-0 flex-1">
        {(swipe ? [swipe.from, swipe.to] : [current]).map((page) => (
          <PagePane key={page} page={page} current={current} swipe={swipe} slidIn={slidIn} swipeable>
            <section aria-label={NAMES[page]} className="ra-motion-page-enter min-h-full px-6 pt-5">
              <h2 className="font-serif text-xl">{NAMES[page]}</h2>
              <TextField label={`Write in ${NAMES[page]}`} />
              <div role="group" aria-label={`Wide table in ${NAMES[page]}`} className="mt-4 overflow-x-auto">
                <div className="h-16 w-[60rem] bg-fg/10" />
              </div>
              <p className="mt-4 h-[40rem]">A page longer than the screen.</p>
            </section>
          </PagePane>
        ))}
      </div>
      <p role="status">{NAMES[current]}</p>
    </div>
  );
}

/**
 * A phone's primary pages lie side by side in the navigation's order. The page
 * follows the finger with its neighbour beside it, and lets go to one of them.
 */
const meta = {
  title: "Interface/Navigation/PageSwipe",
  component: Pages,
  args: { start: "agent" },
} satisfies Meta<typeof Pages>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A finger put on `target`, moved in steps and let go. The browser's own touches need a device: the phones' e2e suites use those. */
function finger(target: Element) {
  const { left, top, width } = target.getBoundingClientRect();
  let x = left + Math.min(width, 352) / 2;
  let y = top + 8;
  const send = (type: string) => {
    const touch = new Touch({ identifier: 1, target, clientX: x, clientY: y });
    const down = type === "touchstart" || type === "touchmove";
    const event = new TouchEvent(type, {
      bubbles: true,
      cancelable: true,
      touches: down ? [touch] : [],
      changedTouches: [touch],
    });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  send("touchstart");
  return {
    async move(dx: number, dy = 0, steps = 6) {
      let taken = false;
      for (let step = 0; step < steps; step += 1) {
        x += dx / steps;
        y += dy / steps;
        taken = send("touchmove");
        await new Promise(requestAnimationFrame);
      }
      return taken;
    },
    /** Holds still long enough that letting go is no flick. */
    hold: () => new Promise((resolve) => setTimeout(resolve, 120)),
    lift: () => send("touchend"),
  };
}

export const SwipeToTheNext: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const status = canvas.getByRole("status");
    const text = (page: string) => within(canvas.getByRole("region", { name: page })).getByText(/longer than/);

    // Both show while the finger is down, side by side, and the neighbour is out of reach.
    let touch = finger(text("Agent"));
    await touch.move(-200);
    const notes = await waitFor(() => canvasElement.querySelector('section[aria-label="Notes"]')!);
    const agent = canvas.getByRole("region", { name: "Agent" });
    await expect(notes.closest("[inert]")).not.toBeNull();
    await expect(
      Math.abs(notes.getBoundingClientRect().left - agent.getBoundingClientRect().right),
    ).toBeLessThanOrEqual(16);
    await expect(status).toHaveTextContent("Agent");
    touch.lift();
    await expect(status).toHaveTextContent("Notes");
    await waitFor(() => expect(canvas.getAllByRole("region", { name: /Agent|Notes/ })).toHaveLength(1));
    await expect(canvas.getByRole("region", { name: "Notes" })).toBe(notes);
    await expect(canvas.getByTestId("track").style.transform).toBe("");

    // The last page has none after it.
    touch = finger(text("Notes"));
    await expect(await touch.move(-200)).toBe(false);
    touch.lift();
    await expect(status).toHaveTextContent("Notes");

    // Back the other way, twice, the second before the first has come to rest.
    touch = finger(text("Notes"));
    await touch.move(200);
    touch.lift();
    await expect(status).toHaveTextContent("Agent");
    touch = finger(text("Agent"));
    await touch.move(200);
    touch.lift();
    await expect(status).toHaveTextContent("Library");
    await waitFor(() => expect(canvas.getByTestId("track").style.transform).toBe(""));
    await expect(canvas.getAllByRole("region", { name: /Library|Agent|Notes/ })).toHaveLength(1);
  },
};

export const GivenUp: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const status = canvas.getByRole("status");
    const page = canvas.getByRole("region", { name: "Agent" });
    const touch = finger(within(page).getByText(/longer than/));
    await touch.move(-60);
    await touch.hold();
    await touch.move(-1, 0, 1);
    touch.lift();
    await waitFor(() => expect(canvas.getByTestId("track").style.transform).toBe(""));
    await expect(status).toHaveTextContent("Agent");
    await expect(canvas.getByRole("region", { name: "Agent" })).toBe(page);
    await expect(canvasElement.querySelector('section[aria-label="Notes"]')).toBeNull();
  },
};

/** Scrolling, writing, selecting and what scrolls sideways itself keep their touches. */
export const LeftToThePage: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const status = canvas.getByRole("status");
    const paragraph = canvas.getByText(/longer than/);

    let touch = finger(paragraph);
    await expect(await touch.move(-40, -160)).toBe(false);
    touch.lift();

    touch = finger(canvas.getByRole("textbox"));
    await expect(await touch.move(-200)).toBe(false);
    touch.lift();

    // The table scrolls to its end first; back at its start, a swipe right is the pages'.
    const table = canvas.getByRole("group", { name: "Wide table in Agent" });
    touch = finger(table.firstElementChild!);
    await expect(await touch.move(-200)).toBe(false);
    touch.lift();

    getSelection()!.selectAllChildren(paragraph);
    touch = finger(paragraph);
    await expect(await touch.move(-200)).toBe(false);
    touch.lift();
    getSelection()!.removeAllRanges();

    // A gesture inside the page claims a move by preventing its default.
    const claim = (event: Event) => event.preventDefault();
    paragraph.addEventListener("touchmove", claim);
    touch = finger(paragraph);
    await touch.move(-200);
    touch.lift();
    paragraph.removeEventListener("touchmove", claim);
    await expect(status).toHaveTextContent("Agent");
    await expect(canvas.getByTestId("track").style.transform).toBe("");

    touch = finger(table.firstElementChild!);
    await expect(await touch.move(200)).toBe(true);
    touch.lift();
    await expect(status).toHaveTextContent("Library");
    await userEvent.click(canvas.getByRole("textbox"));
    await expect(canvas.getByRole("textbox")).toHaveFocus();
  },
};
