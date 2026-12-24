import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChatSetupNotice } from "./ChatSetupGate";

/** What a conversation shows in place of its openings while no AI is set up. */
const meta = {
  title: "Features/AI/ChatSetupNotice",
  component: ChatSetupNotice,
} satisfies Meta<typeof ChatSetupNotice>;

export default meta;
type Story = StoryObj<typeof meta>;

/** In a book's chat panel. */
export const InABook: Story = {
  decorators: [
    (Story) => (
      <div className="w-[320px] py-16">
        <Story />
      </div>
    ),
  ],
};

/** On the Agent page. */
export const AgentPage: Story = { args: { size: "display" } };
