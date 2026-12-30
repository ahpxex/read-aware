import { useState, type ComponentProps } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { SpecimenGroup } from "./SpecimenGroup";

const sizes = [
  ["small", "Small", 14],
  ["medium", "Medium", 18],
  ["large", "Large", 23],
  ["x-large", "XL", 29],
] as const;

const meta = {
  title: "Design System/Components/SpecimenGroup",
  component: SpecimenGroup,
  args: {
    label: "Font Size",
    value: "medium",
    spread: true,
    options: sizes.map(([value, label, size]) => ({
      value,
      label,
      specimen: (
        <span className="font-serif" style={{ fontSize: size }}>
          A
        </span>
      ),
    })),
    onChange: () => {},
  },
  render: (args) => <Controlled {...args} />,
} satisfies Meta<typeof SpecimenGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

function Controlled(args: ComponentProps<typeof SpecimenGroup>) {
  const [value, setValue] = useState(args.value);
  return (
    <div className="w-80">
      <SpecimenGroup {...args} value={value} onChange={setValue} />
    </div>
  );
}

/** Each choice is a sample of itself; its name stands beside the label. */
export const Default: Story = {};

/** A value between the choices: none is marked, and the label's line says the value. */
export const BetweenChoices: Story = { args: { value: "", valueText: "21 px" } };

export const Disabled: Story = { args: { disabled: true } };

/** One line of a settings plate: the label leads, and the samples end the row. */
export const Row: Story = {
  args: { layout: "row" },
  render: (args) => <SpecimenGroup {...args} />,
};
