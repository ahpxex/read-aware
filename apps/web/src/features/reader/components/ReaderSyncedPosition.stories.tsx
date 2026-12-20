import type { Meta, StoryObj } from "@storybook/react-vite";
import { ReaderSyncedPosition } from "./ReaderSyncedPosition";

/**
 * Another device read this book later than the place shown here, and the
 * offer to go there floats over the bottom of the page until taken or
 * dismissed. The reader never moves by itself.
 */
const meta = {
  title: "Interface/Reader/ReaderSyncedPosition",
  component: ReaderSyncedPosition,
  parameters: { layout: "centered" },
  args: { place: { kind: "chapter", title: "Chapter 3 Bad Smells in Code" }, onGo: () => {}, onDismiss: () => {} },
} satisfies Meta<typeof ReaderSyncedPosition>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The place falls in a chapter of the contents: the offer names it. */
export const InChapter: Story = {};

/** A fixed-layout book's page, the same on every device. */
export const OnPage: Story = { args: { place: { kind: "page", page: 42 } } };

/** Nothing short to name the place by. */
export const Elsewhere: Story = { args: { place: null } };

/** A long chapter title is cut short; the whole message stays readable to assistive technology. */
export const LongChapter: Story = {
  args: {
    place: {
      kind: "chapter",
      title: "Chapter 12 Dealing with Generalization, Inheritance, Delegation and the Many Ways They Go Wrong",
    },
  },
};
