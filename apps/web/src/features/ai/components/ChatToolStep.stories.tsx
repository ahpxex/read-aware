import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { ChatToolStep } from "./ChatToolStep";

const meta = {
  title: "Interface/AI/ChatToolStep",
  component: ChatToolStep,
  decorators: [
    (Story) => (
      <div className="max-w-md bg-[var(--ra-main-surface-color)] p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ChatToolStep>;

export default meta;
type Story = StoryObj<typeof meta>;

/** In flight: expanded automatically so the live input and progress are visible. */
export const Running: Story = {
  args: {
    part: {
      type: "tool",
      id: "t1",
      tool: "search_memory",
      detail: "reading goals",
      input: '{\n  "query": "reading goals"\n}',
      state: "running",
    },
  },
};

/** Settled: collapses immediately, with both the input and result available on demand. */
export const Done: Story = {
  args: {
    part: {
      type: "tool",
      id: "t2",
      tool: "get_annotations",
      input: "{}",
      output: '{\n  "annotations": []\n}',
      state: "done",
    },
  },
};

/**
 * Failed: an understated "Failed" after the row — no red banner. Its trace
 * gives the reason in the app's words for the tool's error code; the raw
 * failure the model saw never shows.
 */
export const Failed: Story = {
  args: {
    part: {
      type: "tool",
      id: "t3",
      tool: "search_book_text",
      detail: "deliberate practice",
      input: '{\n  "queries": ["deliberate practice"]\n}',
      output: "[library/content-unavailable] chapter cache missing for b1",
      state: "error",
      errorCode: "library/content-unavailable",
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: /Searching the text · deliberate practice · Failed/ }));
    await waitFor(() => expect(canvas.getByText("This book's content isn't available on this device.")).toBeVisible());
    await expect(canvas.queryByText(/chapter cache missing/)).not.toBeInTheDocument();
  },
};

/** Failed with no code the app knows: the trace says so in general words. */
export const FailedWithoutCode: Story = {
  args: {
    part: {
      type: "tool",
      id: "t5",
      tool: "web_fetch",
      detail: "https://example.org/essay",
      input: '{\n  "url": "https://example.org/essay"\n}',
      output: "socket hang up",
      state: "error",
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: /Reading web page .* · Failed/ }));
    await waitFor(() => expect(canvas.getByText("This step could not be completed.")).toBeVisible());
    await expect(canvas.queryByText("socket hang up")).not.toBeInTheDocument();
  },
};

/**
 * Interrupted: the reply was stopped (or the app quit) while the call ran. It
 * says so instead of passing for done; what it streamed before the stop stays
 * in its trace.
 */
export const Interrupted: Story = {
  args: {
    part: {
      type: "tool",
      id: "t6",
      tool: "web_search",
      detail: "Ericsson expertise",
      input: '{\n  "query": "Ericsson expertise"\n}',
      output: "Found 2 of 5 results before the search stopped.",
      state: "interrupted",
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole("button", { name: /Searching the web · Ericsson expertise · Interrupted/ }),
    ).toBeVisible();
  },
};

/** Interrupted before it sent anything: no trace to open, a stop mark in place of the done tick. */
export const InterruptedWithoutTrace: Story = {
  args: {
    part: { type: "tool", id: "t7", tool: "get_annotations", state: "interrupted" },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("· Interrupted", { exact: false })).toBeVisible();
    await expect(canvas.queryByRole("button")).not.toBeInTheDocument();
  },
};

/** A tool name outside the label map (a future backend's) falls back to the generic row instead of disappearing. */
export const UnknownTool: Story = {
  args: {
    part: { type: "tool", id: "t4", tool: "summarize_chapter", detail: "chapter 3", state: "done" },
  },
};
