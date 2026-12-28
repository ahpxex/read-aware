import { useState, type ComponentProps } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { Rows, SquaresFour } from "@phosphor-icons/react";
import { ChoiceGroup } from "./ChoiceGroup";

const meta = {
  title: "Design System/Components/ChoiceGroup",
  component: ChoiceGroup,
} satisfies Meta<typeof ChoiceGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

function ControlledChoiceGroup(args: ComponentProps<typeof ChoiceGroup>) {
  const [value, setValue] = useState(args.value);
  return <ChoiceGroup {...args} value={value} onChange={setValue} />;
}

export const Invalid: Story = {
  args: {
    label: "Color",
    value: "yellow",
    options: [
      { value: "yellow", label: "Yellow" },
      { value: "green", label: "Green" },
    ],
    onChange: () => {},
    error: "An annotation changed. Refresh before trying again.",
  },
};

export const Default: Story = {
  args: {
    label: "Theme",
    value: "warm",
    options: [
      { value: "light", label: "Light" },
      { value: "warm", label: "Warm" },
      { value: "dark", label: "Dark" },
    ],
    onChange: () => {},
  },
  render: (args) => <ControlledChoiceGroup {...args} />,
};

/** A setting of a panel: the line is shared out among the choices, and the bar can be dragged along it. */
export const Track: Story = {
  args: {
    label: "Line Spacing",
    value: "comfortable",
    layout: "track",
    options: [
      { value: "compact", label: "Compact" },
      { value: "comfortable", label: "Comfortable" },
      { value: "relaxed", label: "Relaxed" },
    ],
    onChange: () => {},
  },
  render: (args) => (
    <div className="w-80">
      <ControlledChoiceGroup {...args} />
    </div>
  ),
};

/** No choice is the value: no bar, and the label's line says the value instead. */
export const TrackBetweenChoices: Story = {
  ...Track,
  args: { ...Track.args, value: "", valueText: "1.7" },
};

/** More names than the line has room for: the label's line names the chosen one, and what the pointer is over. */
export const TrackWithoutRoomForNames: Story = {
  ...Track,
  args: {
    ...Track.args,
    label: "Font Weight",
    value: "semibold",
    options: ["Light", "Regular", "Medium", "Semibold", "Bold", "Extra Bold", "Black"].map((label) => ({
      value: label.toLowerCase(),
      label,
    })),
  },
};

/** Stacked rows for longer sets in a narrow menu, such as the shelf's sort order. */
export const List: Story = {
  args: {
    label: "Sort by",
    value: "recent",
    layout: "list",
    options: [
      { value: "recent", label: "Recently read" },
      { value: "added", label: "Date added" },
      { value: "title", label: "Title" },
      { value: "author", label: "Author" },
    ],
    onChange: () => {},
  },
  render: Default.render,
};

export const WithIcons: Story = {
  args: {
    label: "Layout",
    value: "grid",
    options: [
      { value: "grid", label: "Grid", icon: <SquaresFour size={15} weight="regular" /> },
      { value: "list", label: "List", icon: <Rows size={15} weight="regular" /> },
    ],
    onChange: () => {},
  },
  render: Default.render,
};

const SETTINGS = [
  { label: "Line spacing", value: "comfortable", options: ["Compact", "Comfortable", "Relaxed"] },
  { label: "Paragraph spacing", value: "normal", options: ["Tight", "Normal", "Loose"] },
  { label: "Page margins", value: "wide", options: ["Narrow", "Medium", "Wide"] },
].map((setting) => ({
  ...setting,
  options: setting.options.map((label) => ({ value: label.toLowerCase(), label })),
}));

function SettingsList({ width }: { width: number }) {
  return (
    <div style={{ width }}>
      {SETTINGS.map((setting) => (
        <ControlledChoiceGroup key={setting.label} layout="row" {...setting} onChange={() => {}} />
      ))}
    </div>
  );
}

const edges = (element: Element) => element.getBoundingClientRect();

/** One line per setting in a settings list: the label leads, and the choices end at the trailing edge. */
export const Row: Story = {
  args: { value: "", options: [], onChange: () => {} },
  render: () => <SettingsList width={496} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    for (const { label, options } of SETTINGS) {
      const group = canvas.getByRole("group", { name: label });
      const last = edges(within(group).getByRole("button", { name: options[options.length - 1]!.label }));
      const title = edges(canvas.getByText(label));
      await expect(Math.abs(last.right - edges(group).right)).toBeLessThan(1);
      await expect(Math.abs((last.top + last.bottom) / 2 - (title.top + title.bottom) / 2)).toBeLessThan(1);
    }
  },
};

/** Too narrow for the label and the choices together: the choices go under the label, where it starts. */
export const NarrowRow: Story = {
  args: Row.args,
  render: () => <SettingsList width={240} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const group = canvas.getByRole("group", { name: "Line spacing" });
    const first = edges(within(group).getByRole("button", { name: "Compact" }));
    const title = edges(canvas.getByText("Line spacing"));
    await expect(first.top).toBeGreaterThanOrEqual(title.bottom);
    await expect(Math.abs(first.left - title.left)).toBeLessThan(1);
  },
};
