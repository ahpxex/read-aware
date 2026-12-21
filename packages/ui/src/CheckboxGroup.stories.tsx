import { useState, type ComponentProps } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { CheckboxGroup } from "./CheckboxGroup";

const meta = {
  title: "Design System/Components/CheckboxGroup",
  component: CheckboxGroup,
} satisfies Meta<typeof CheckboxGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

function ControlledCheckboxGroup(args: ComponentProps<typeof CheckboxGroup>) {
  const [value, setValue] = useState(args.value);
  return <CheckboxGroup {...args} value={value} onChange={setValue} />;
}

const weekdays = [
  { value: "mon", label: "Mon" },
  { value: "tue", label: "Tue" },
  { value: "wed", label: "Wed" },
  { value: "thu", label: "Thu" },
  { value: "fri", label: "Fri" },
  { value: "sat", label: "Sat" },
  { value: "sun", label: "Sun" },
];

/** Short options wrap into rows, as a reminder's weekdays do. */
export const Weekdays: Story = {
  args: {
    label: "Repeat on",
    value: ["mon", "wed", "fri"],
    options: weekdays,
    onChange: () => {},
  },
  render: (args) => <ControlledCheckboxGroup {...args} />,
};

/** Longer options with descriptions stack one per line. */
export const List: Story = {
  args: {
    label: "Include",
    layout: "list",
    value: ["highlights"],
    options: [
      { value: "highlights", label: "Highlights", description: "Passages you marked in the text." },
      { value: "notes", label: "Notes", description: "What you wrote beside them." },
      { value: "bookmarks", label: "Bookmarks" },
    ],
    helperText: "Exports keep the book's reading order.",
    onChange: () => {},
  },
  render: (args) => <ControlledCheckboxGroup {...args} />,
};

/** The error describes the whole group and replaces its helper text. */
export const Invalid: Story = {
  args: {
    label: "Repeat on",
    value: [],
    options: weekdays,
    helperText: "Pick the days it rings.",
    error: "Choose at least 1 option.",
    onChange: () => {},
  },
};

export const Disabled: Story = {
  args: {
    label: "Repeat on",
    value: ["sat", "sun"],
    options: weekdays,
    disabled: true,
    onChange: () => {},
  },
};
