import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./Button";
import { ScrollArea } from "./ScrollArea";
import { Sheet, type SheetHeight } from "./Sheet";

/**
 * A phone's sheet: it rises from the bottom edge of its container and closes by
 * pulling it down, swiping it left, a tap beside it or Escape. `content` is as
 * high as what it holds; `half`, `most` and `full` keep their height whatever
 * they hold. In a window the same content belongs in a `Dialog` or a `Popover`.
 */
const meta = {
  title: "Design System/Components/Sheet",
  component: Sheet,
  parameters: { layout: "fullscreen" },
  args: { active: "sheet", render: () => ({ title: "", body: null }), onClose: () => {} },
} satisfies Meta<typeof Sheet>;

export default meta;
type Story = StoryObj<typeof meta>;

function Phone({ height, scrim }: { height: SheetHeight; scrim?: boolean }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="relative mx-auto h-dvh max-w-sm overflow-hidden bg-surface">
      <div className="p-6">
        <Button onClick={() => setOpen(true)}>Open</Button>
      </div>
      <Sheet
        active={open ? "sheet" : null}
        scrim={scrim}
        onClose={() => setOpen(false)}
        render={() => ({
          title: "Chapter notes",
          height,
          body: (
            <ScrollArea className="min-h-0 flex-1 px-5 pb-6">
              {Array.from({ length: height === "content" ? 4 : 40 }, (_, index) => (
                <p key={index} className="py-1 text-sm">
                  Note {index + 1}: a passage worth coming back to.
                </p>
              ))}
            </ScrollArea>
          ),
        })}
      />
    </div>
  );
}

/** As high as what it holds. */
export const Content: Story = { render: () => <Phone height="content" /> };

/** Something to read, at one height from the start. */
export const Most: Story = { render: () => <Phone height="most" /> };

/** About the page above it, which stays lit and in reach. */
export const HalfWithoutScrim: Story = { render: () => <Phone height="half" scrim={false} /> };
