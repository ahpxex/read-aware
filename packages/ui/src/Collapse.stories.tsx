import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./Button";
import { Collapse } from "./Collapse";

const meta = {
  title: "Design System/Components/Collapse",
  component: Collapse,
  args: { open: true, children: null },
} satisfies Meta<typeof Collapse>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Toggle to see the panel glide open and shut; the paragraph below follows it. */
export const Toggle: Story = {
  render: function Render() {
    const [open, setOpen] = useState(false);
    return (
      <div className="max-w-md space-y-3">
        <Button variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          {open ? "Hide details" : "Show details"}
        </Button>
        <Collapse open={open}>
          <p className="pb-3 text-sm leading-relaxed text-fg-muted">
            The panel animates its height, so the text below moves smoothly instead of jumping when it opens or closes.
          </p>
        </Collapse>
        <p className="text-sm text-fg">Content below the panel.</p>
      </div>
    );
  },
};
