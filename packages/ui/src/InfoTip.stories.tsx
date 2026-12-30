import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";
import { InfoTip } from "./InfoTip";

const EXPLANATION =
  "Closing the window keeps ReadAware in the menu bar, so reminders still ring. Quit from the menu bar icon or with ⌘Q.";

const meta = {
  title: "Design System/Components/InfoTip",
  component: InfoTip,
  parameters: { layout: "padded" },
  args: { children: EXPLANATION, labelledBy: "info-tip-title" },
  render: (args) => (
    <div className="min-h-40 pt-28">
      <p className="font-sans text-sm font-medium text-fg">
        <span id="info-tip-title">Keep running in the background</span>
        <InfoTip {...args} className="ml-1" />
      </p>
    </div>
  ),
} satisfies Meta<typeof InfoTip>;

export default meta;
type Story = StoryObj<typeof meta>;

const mark = (canvasElement: HTMLElement) =>
  within(canvasElement).getByRole("button", { name: /Keep running in the background/, description: EXPLANATION });

/** At rest it is one small mark; a screen reader hears the explanation with it. */
export const Default: Story = {};

/** The pointer opens it, and it stays while the pointer is on the text. */
export const UnderThePointer: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.hover(mark(canvasElement));
    await waitFor(() => expect(screen.getByRole("tooltip")).toHaveTextContent(EXPLANATION));
  },
};

/** A tap opens it and a second one closes it; so does Escape. */
export const AtATap: Story = {
  play: async ({ canvasElement }) => {
    const button = mark(canvasElement);
    await userEvent.click(button);
    await waitFor(() => expect(screen.getByRole("tooltip")).toBeVisible());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  },
};
