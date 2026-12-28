import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import { OptionStepperRow } from "./OptionStepperRow";

const SIZES = ["Small", "Medium", "Large"].map((label) => ({ value: label.toLowerCase(), label }));

function SizeRow() {
  const [value, setValue] = useState("medium");
  return (
    <div className="w-80">
      <OptionStepperRow
        borderless
        label="Font size"
        value={value}
        options={SIZES}
        onChange={setValue}
        decrementLabel="Smaller text"
        incrementLabel="Larger text"
      />
    </div>
  );
}

const meta = {
  title: "Interface/Settings/OptionStepperRow",
  component: SizeRow,
} satisfies Meta<typeof SizeRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvasElement }) => {
    const group = within(within(canvasElement).getByRole("group", { name: "Font size" }));
    const larger = group.getByRole("button", { name: "Larger text" });
    await expect(group.getByRole("status")).toHaveTextContent("Medium");
    await userEvent.click(larger);
    await expect(group.getByRole("status")).toHaveTextContent("Large");
    // The last step: there is nothing larger to go to.
    await expect(larger).toBeDisabled();
    await userEvent.click(group.getByRole("button", { name: "Smaller text" }));
    await expect(group.getByRole("status")).toHaveTextContent("Medium");
  },
};
