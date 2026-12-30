import { useState } from "react";
import type { ComponentProps } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { TimeField } from "./TimeField";

const meta = {
  title: "Design System/Components/TimeField",
  component: TimeField,
} satisfies Meta<typeof TimeField>;

export default meta;
type Story = StoryObj<typeof meta>;

function ControlledTimeField(args: ComponentProps<typeof TimeField>) {
  const [value, setValue] = useState(args.value ?? "");
  return <TimeField {...args} value={value} onChange={setValue} />;
}

export const Default: Story = {
  args: { label: "Day starts at", value: "07:00" },
  render: (args) => <ControlledTimeField {...args} />,
};

export const WithHelperText: Story = {
  args: {
    label: "Night starts at",
    value: "19:00",
    helperText: "Runs until the day slot starts again.",
  },
  render: (args) => <ControlledTimeField {...args} />,
};

/** Finer granularity for schedules that care about the quarter hour. */
export const MinuteSteps: Story = {
  args: { label: "Reminder at", value: "21:45", minuteStep: 15 },
  render: (args) => <ControlledTimeField {...args} />,
};

/** An unparseable stored value reads as unset rather than as midnight. */
export const Unset: Story = {
  args: { label: "Starts at", value: "" },
  render: (args) => <ControlledTimeField {...args} />,
};

/** Inside a settings row whose title already names the time. */
export const HiddenLabel: Story = {
  args: { label: "Time", value: "21:00", hideLabel: true },
  render: (args) => <ControlledTimeField {...args} />,
};

/** The control of a settings row: no frame, and the size of the row's other values. */
export const Row: Story = {
  args: { label: "Time", value: "21:00", hideLabel: true, variant: "row" },
  render: (args) => <ControlledTimeField {...args} />,
};

export const WithError: Story = {
  args: { label: "Starts at", value: "07:00", error: "Pick a different time." },
};
