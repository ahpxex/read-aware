import { useState } from "react";
import type { ComponentProps } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Dialog } from "./Dialog";
import { Button } from "./Button";
import { ScrollArea } from "./ScrollArea";

const meta = {
  title: "Design System/Components/Dialog",
  component: Dialog,
} satisfies Meta<typeof Dialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    open: true,
    title: "Remove from shelf",
    children: "This will remove the item from your shelf. You can always add it back later.",
    onClose: () => {},
  },
};

/** A quiet confirmation that leaves the surrounding content sharp. */
export const DimBackdrop: Story = {
  args: {
    open: true,
    onClose: () => {},
    title: "Open external link?",
    backdrop: "dim",
    children: "This link will open in your default browser.",
  },
};

/**
 * A bounded dialog never outgrows the window: long content scrolls in a
 * region that fills the panel below its title.
 */
export const Bounded: Story = {
  args: {
    open: true,
    onClose: () => {},
    title: "Chapter notes",
    bounded: true,
    children: (
      <ScrollArea className="min-h-0 flex-1">
        {Array.from({ length: 40 }, (_, index) => (
          <p key={index} className="py-1">
            Note {index + 1}: a passage worth coming back to.
          </p>
        ))}
      </ScrollArea>
    ),
  },
};

export const Interactive: Story = {
  args: {
    open: false,
    onClose: () => {},
    title: "Confirm action",
    children: "Are you sure you want to proceed?",
  },
  render: (args) => <DialogDemo {...args} />,
};

function DialogDemo(args: ComponentProps<typeof Dialog>) {
  const [open, setOpen] = useState(args.open);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open dialog</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={args.title}>
        <p>{args.children}</p>
      </Dialog>
    </>
  );
}
