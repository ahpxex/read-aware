import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { RatingInput } from "./RatingInput";

const meta = {
  title: "Design System/Components/RatingInput",
  component: RatingInput,
} satisfies Meta<typeof RatingInput>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Display: Story = {
  args: { label: "Rating", value: 3.5 },
};

export const Unrated: Story = {
  args: { label: "Rating", value: null },
};

function EditableRating(props: { label: string; value: number | null }) {
  const [value, setValue] = useState<number | null>(props.value);
  return <RatingInput label={props.label} value={value} onChange={setValue} />;
}

/** Click a star's left half for a half star; arrows step by half a star, Delete clears. */
export const Editable: Story = {
  args: { label: "Your rating", value: 4 },
  render: (args) => <EditableRating label={args.label} value={args.value} />,
};
