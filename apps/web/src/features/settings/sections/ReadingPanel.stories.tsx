import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { readerPreferencesAtom } from "@/state/ui";
import { seed, withAtoms } from "@/story-support/atoms";
import { DEFAULT_READER_PREFERENCES } from "../lib/reader-settings";
import { ReadingPanel } from "./ReadingPanel";

const meta = {
  title: "Interface/Settings/ReadingPanel",
  component: ReadingPanel,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ReadingPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The reading section on jotai defaults: live preview pinned on top, then
    typography, layout, and page-color choices. Note: changing controls writes
    through `readerPreferencesAtom` to this Storybook origin's localStorage. */
export const Default: Story = {};

/** The largest type: the pinned preview keeps its height without scrolling and ends on a whole line, so the
    controls keep their room. */
export const LargestType: Story = {
  decorators: [
    withAtoms(
      seed(readerPreferencesAtom, {
        ...DEFAULT_READER_PREFERENCES,
        fontSize: "xxx-large",
        lineSpacing: "relaxed",
        paragraphSpacing: "loose",
      }),
    ),
  ],
  play: async ({ canvasElement }) => {
    const preview = within(canvasElement).getByRole("region", { name: "Reading preview" });
    await expect(preview.getBoundingClientRect().height).toBeLessThanOrEqual(290);
    const quote = within(preview).getByRole("blockquote");
    await expect(quote.scrollHeight).toBe(quote.clientHeight);
  },
};
