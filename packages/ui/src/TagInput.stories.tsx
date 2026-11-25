import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { TagInput } from "./TagInput";

const meta = {
  title: "Design System/Components/TagInput",
  component: TagInput,
} satisfies Meta<typeof TagInput>;

export default meta;
type Story = StoryObj<typeof meta>;

function StatefulTags(props: React.ComponentProps<typeof TagInput>) {
  const [values, setValues] = useState<string[]>([...props.values]);
  return <TagInput {...props} values={values} onChange={setValues} />;
}

/** Enter or a comma adds the typed tag; Backspace in the empty field removes the last one. */
export const Default: Story = {
  args: {
    label: "Tags",
    values: ["Science fiction", "To reread"],
    suggestions: ["Science fiction", "History", "Philosophy", "To reread"],
    placeholder: "Add a tag",
    onChange: () => {},
  },
  render: (args) => <StatefulTags {...args} />,
};

export const Empty: Story = {
  args: { label: "Tags", values: [], placeholder: "Add a tag", onChange: () => {} },
};

/** Among other details: no visible label or underline, a quiet "+ Add a tag" after the chips. */
export const Inline: Story = {
  args: {
    label: "Tags",
    values: ["Science fiction", "To reread"],
    suggestions: ["Science fiction", "History", "Philosophy", "To reread"],
    placeholder: "Add a tag",
    variant: "inline",
    onChange: () => {},
  },
  render: (args) => <StatefulTags {...args} />,
};
