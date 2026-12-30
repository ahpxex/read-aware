import { useState, type ComponentProps } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { SwatchGroup } from "./SwatchGroup";

const meta = {
  title: "Design System/Components/SwatchGroup",
  component: SwatchGroup,
} satisfies Meta<typeof SwatchGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

function ControlledSwatchGroup(args: ComponentProps<typeof SwatchGroup>) {
  const [value, setValue] = useState(args.value);
  return (
    <div className="w-80">
      <SwatchGroup {...args} value={value} onChange={setValue} />
    </div>
  );
}

const LIGHT = { background: "#fafaf9", foreground: "#1c1917" };
const DARK = { background: "#1c1917", foreground: "#e7e5e4" };
const OPTIONS = [
  { value: "auto", label: "Auto", colors: LIGHT, alternate: DARK },
  { value: "light", label: "Light", colors: LIGHT },
  { value: "warm", label: "Cream", colors: { background: "#f7f1e4", foreground: "#292524" } },
  { value: "sepia", label: "Sepia", colors: { background: "#f1e2c9", foreground: "#2e251d" } },
  { value: "dark", label: "Dark", colors: DARK },
  { value: "gutenberg", label: "Gutenberg", colors: { background: "#f6f1e3", foreground: "#3b2f22" } },
  { value: "nocturne", label: "Nocturne", colors: { background: "#0f1720", foreground: "#c9d4df" } },
];

/** Page colors by how they look; "Auto" shows both halves it switches between. */
export const PageColors: Story = {
  args: { ariaLabel: "Page Color", value: "warm", options: OPTIONS, onChange: () => {} },
  render: (args) => <ControlledSwatchGroup {...args} />,
};

/** With a visible label, like ChoiceGroup's. */
export const Labeled: Story = {
  ...PageColors,
  args: { ...PageColors.args, label: "Page Color", ariaLabel: undefined },
};

/** Spread over the row, the first and last circles at its ends. */
export const Spread: Story = {
  args: { ...Labeled.args, spread: true },
  render: (args) => (
    <div className="w-80">
      <ControlledSwatchGroup {...args} />
    </div>
  ),
};

/** A name longer than the way to the next circle: the chosen one is named beside the label instead. */
export const SpreadWithoutRoomForNames: Story = {
  ...Spread,
  args: {
    ...Spread.args,
    options: [...OPTIONS, { ...OPTIONS[0]!, value: "gutenberg", label: "Johannes Gutenberg" }],
  },
};

/** Without names: the colors speak for themselves; names are announced only. */
export const Unlabeled: Story = {
  ...PageColors,
  args: { ...PageColors.args, showLabels: false },
};

/** One line of a settings plate: the label leads, the chosen color is named, and the circles end the row. */
export const Row: Story = {
  args: { ...Labeled.args, layout: "row" },
  render: (args) => <SwatchGroup {...args} />,
};
