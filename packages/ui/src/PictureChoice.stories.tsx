import { useState, type ComponentProps } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { PictureChoice } from "./PictureChoice";

const meta = {
  title: "Design System/Components/PictureChoice",
  component: PictureChoice,
} satisfies Meta<typeof PictureChoice>;

export default meta;
type Story = StoryObj<typeof meta>;

function ControlledPictureChoice(args: ComponentProps<typeof PictureChoice>) {
  const [value, setValue] = useState(args.value);
  return (
    <div className="max-w-md">
      <PictureChoice {...args} value={value} onChange={setValue} />
    </div>
  );
}

const line = "block h-1 rounded-full bg-fg/20";

/** Where a page's text stands: seen at once, described with effort. */
export const Default: Story = {
  args: {
    label: "Reading mode",
    value: "single",
    onChange: () => {},
    options: [
      {
        value: "single",
        label: "Single page",
        picture: (
          <span className="mx-auto flex h-full w-1/3 flex-col justify-center gap-2">
            {[1, 2, 3, 4, 5].map((row) => (
              <span key={row} className={line} />
            ))}
          </span>
        ),
      },
      {
        value: "double",
        label: "Two pages",
        picture: (
          <span className="grid h-full grid-cols-2 content-center gap-x-6 gap-y-2 px-6">
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((row) => (
              <span key={row} className={line} />
            ))}
          </span>
        ),
      },
    ],
  },
  render: (args) => <ControlledPictureChoice {...args} />,
};

/** While the choice before it is being saved. */
export const Disabled: Story = { ...Default, args: { ...Default.args, disabled: true } };

/** More than a few: cards of one size, as many beside each other as fit. */
export const Small: Story = {
  ...Default,
  args: {
    ...Default.args,
    size: "small",
    options: ["Library", "Last book", "Notes"].map((label, index) => ({
      value: String(index),
      label,
      picture: (
        <span className="flex h-full flex-col justify-center gap-1.5 px-6">
          {Array.from({ length: index + 2 }, (_, row) => (
            <span key={row} className={line} />
          ))}
        </span>
      ),
    })),
    value: "0",
  },
};
