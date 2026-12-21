import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import type { AnnotationImportState } from "../hooks/useAnnotationImport";
import { AnnotationImportDialog } from "./AnnotationImportDialog";
import { expectScrollsToEdge, findScroller } from "@/story-support/surface-edge";

const shelfOptions = [
  { value: "dune", label: "Dune", description: "Frank Herbert" },
  { value: "walden", label: "Walden", description: "Henry David Thoreau" },
  { value: "pale-fire", label: "Pale Fire", description: "Vladimir Nabokov" },
];

const review: AnnotationImportState = {
  step: "review",
  skipped: { bookmarks: 3, placeholders: 1, unrecognized: 0 },
  rows: [
    { key: "a", title: "Dune (Dune Chronicles, Book 1)", authors: ["Herbert, Frank"], count: 42, bookId: "dune" },
    { key: "b", title: "Walden: or, Life in the Woods", authors: ["Henry David Thoreau"], count: 7, bookId: "walden" },
    { key: "c", title: "A Book Not On This Shelf", authors: ["Someone"], count: 3, bookId: null },
  ],
};

/** The dialog with its target choices live, as the container drives it. */
function Interactive({ initial }: { initial: AnnotationImportState }) {
  const [state, setState] = useState(initial);
  return (
    <AnnotationImportDialog
      state={state}
      shelfOptions={shelfOptions}
      onClose={() => setState({ step: "closed" })}
      onChoose={() => setState(review)}
      onTarget={(key, bookId) =>
        setState((current) =>
          current.step === "review"
            ? { ...current, rows: current.rows.map((row) => (row.key === key ? { ...row, bookId } : row)) }
            : current,
        )
      }
      onStart={() => setState({ step: "importing", done: 20, total: 49 })}
    />
  );
}

const meta = {
  title: "Annotations/AnnotationImportDialog",
  component: Interactive,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof Interactive>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Choose: Story = {
  args: { initial: { step: "choose" } },
  play: async () => {
    const page = within(document.body);
    await expect(await page.findByText(/My Clippings\.txt/)).toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Choose files…" }));
    await expect(await page.findByText("A Book Not On This Shelf")).toBeInTheDocument();
  },
};

export const Review: Story = {
  args: { initial: review },
  play: async () => {
    const page = within(document.body);
    // The unmatched book starts as not imported, and says so.
    await expect(await page.findAllByText("Don't import")).toHaveLength(1);
    await expect(page.getByText("3 bookmarks have no passage and aren't imported.")).toBeInTheDocument();
    // The books scroll to the dialog's edge.
    const dialog = page.getByRole("dialog");
    await expectScrollsToEdge(dialog, await findScroller(dialog));
  },
};

export const NothingFound: Story = {
  args: { initial: { step: "review", rows: [], skipped: { bookmarks: 12, placeholders: 0, unrecognized: 0 } } },
};

export const Importing: Story = {
  args: { initial: { step: "importing", done: 120, total: 310 } },
};

export const Done: Story = {
  args: {
    initial: {
      step: "done",
      skipped: { bookmarks: 3, placeholders: 1, unrecognized: 2 },
      report: {
        placed: 46,
        unplaced: 3,
        duplicates: 12,
        textUnavailable: [{ key: "file-1:0", title: "Walden", code: "library/content-unavailable" }],
        failed: [],
      },
    },
  },
};
