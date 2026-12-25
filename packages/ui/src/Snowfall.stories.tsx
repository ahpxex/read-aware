import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { ChristmasTree } from "./ChristmasTree";
import { Snowfall } from "./Snowfall";

/** The holiday touch of a release made at Christmas: a tree beside its number, and a short snowfall when pressed. */
const meta = {
  title: "Design System/Components/Snowfall",
  component: Snowfall,
  args: { falls: 0 },
} satisfies Meta<typeof Snowfall>;

export default meta;
type Story = StoryObj<typeof meta>;

function Card() {
  const [falls, setFalls] = useState(0);
  return (
    <div className="relative h-80 w-96 rounded-surface border border-border p-6 text-fg">
      0.7.2
      <ChristmasTree label="Let it snow" onPress={() => setFalls((count) => count + 1)} className="ml-1" />
      <Snowfall falls={falls} />
    </div>
  );
}

export const FromTheTree: Story = {
  render: () => <Card />,
};
