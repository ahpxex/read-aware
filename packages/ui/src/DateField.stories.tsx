import { useState } from "react";
import type { ComponentProps } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { DateField } from "./DateField";

const meta = {
  title: "Design System/Components/DateField",
  component: DateField,
} satisfies Meta<typeof DateField>;

export default meta;
type Story = StoryObj<typeof meta>;

function ControlledDateField(args: ComponentProps<typeof DateField>) {
  const [value, setValue] = useState(args.value ?? "");
  return <DateField {...args} value={value} onChange={setValue} />;
}

export const Default: Story = {
  args: { label: "Date", value: "2027-03-14", locale: "en-US", minYear: 2027 },
  render: (args) => <ControlledDateField {...args} />,
};

/** Chinese and Japanese write year, month, day. */
export const ChineseOrder: Story = {
  args: { label: "日期", value: "2027-03-14", locale: "zh-CN", minYear: 2027 },
  render: (args) => <ControlledDateField {...args} />,
};

/** Most of Europe writes day, month, year. */
export const GermanOrder: Story = {
  args: { label: "Datum", value: "2027-03-14", locale: "de-DE", minYear: 2027 },
  render: (args) => <ControlledDateField {...args} />,
};

/** An unparseable stored value reads as unset. */
export const Unset: Story = {
  args: { label: "Date", value: "", locale: "en-US", minYear: 2027 },
  render: (args) => <ControlledDateField {...args} />,
};

/**
 * `min`/`max` bound the years and leave out the months and days outside them
 * in the boundary years; a pick that would land outside clamps to the bound.
 */
export const Bounded: Story = {
  args: { label: "Date", value: "2027-03-20", locale: "en-US", min: "2027-03-14", max: "2028-06-30" },
  render: (args) => <ControlledDateField {...args} />,
};

export const WithError: Story = {
  args: { label: "Date", value: "2027-01-01", locale: "en-US", minYear: 2027, error: "Pick a day in the future." },
};
