import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ComponentProps, useState } from "react";
import { Plate } from "./Plate";
import { TextFieldRow } from "./TextFieldRow";

function StatefulRow(args: ComponentProps<typeof TextFieldRow>) {
  const [value, setValue] = useState(args.value ?? "");
  return (
    <Plate>
      <TextFieldRow {...args} value={value} onChange={(event) => setValue(event.target.value)} />
    </Plate>
  );
}

const meta = {
  title: "Design System/Components/TextFieldRow",
  component: TextFieldRow,
  parameters: { layout: "padded" },
  args: { label: "Primary model", placeholder: "Choose a model" },
  render: (args) => <StatefulRow {...args} />,
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TextFieldRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** What the value is, behind the mark; what the reader needs first, under the label. */
export const Explained: Story = {
  args: {
    label: "API key",
    type: "password",
    hint: "Kept on this device only.",
    description: "Get a key from your provider.",
  },
};

/** What is wrong stands under the field, beside the value it is about. */
export const WithError: Story = {
  args: { label: "Server URL", value: "nas.local", error: "Start the address with https://" },
};
