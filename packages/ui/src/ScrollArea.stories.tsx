import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { Button } from "./Button";
import { ScrollArea } from "./ScrollArea";

const meta = {
  title: "Design System/Components/ScrollArea",
  component: ScrollArea,
} satisfies Meta<typeof ScrollArea>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Text overflows and nothing in it takes focus, so the area is a tab stop of
 * its own: Tab reaches it and the arrow keys scroll it.
 */
export const Default: Story = {
  play: async ({ canvasElement }) => {
    const area = within(canvasElement).getByRole("region", { name: "Items" });
    await waitFor(() => expect(area).toHaveAttribute("tabindex", "0"));
    // Scrolling a focused area by key is the browser's own; synthetic key
    // events do not scroll, so reaching it is what this checks.
    await userEvent.tab();
    await expect(area).toHaveFocus();
  },
  render: () => (
    <ScrollArea aria-label="Items" className="h-48 w-64 border border-border p-4">
      <div className="flex flex-col gap-2 font-sans text-sm text-fg-muted">
        {Array.from({ length: 20 }, (_, i) => (
          <p key={i}>Item {i + 1}</p>
        ))}
      </div>
    </ScrollArea>
  ),
};

export const Horizontal: Story = {
  render: () => (
    <ScrollArea className="h-24 w-64 border border-border p-4">
      <div className="flex w-[800px] gap-3">
        {Array.from({ length: 12 }, (_, i) => (
          <div
            key={i}
            className="flex h-12 w-16 shrink-0 items-center justify-center bg-fill font-sans text-caption text-fg-muted"
          >
            {i + 1}
          </div>
        ))}
      </div>
    </ScrollArea>
  ),
};

/** Its content has tab stops, which scroll it into view: the area adds none. */
export const WithFocusableContent: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "Action 1" })).toHaveFocus();
    await expect(canvasElement.querySelector(".ra-scrollarea")).not.toHaveAttribute("tabindex");
  },
  render: () => (
    <ScrollArea className="h-48 w-64 border border-border p-4">
      <div className="flex flex-col items-start gap-2">
        {Array.from({ length: 12 }, (_, i) => (
          <Button key={i} size="sm" variant="ghost">
            Action {i + 1}
          </Button>
        ))}
      </div>
    </ScrollArea>
  ),
};
