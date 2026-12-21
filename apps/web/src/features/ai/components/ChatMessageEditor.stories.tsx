import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChatMessageEditor } from "./ChatMessageEditor";

const meta = {
  title: "Interface/AI/ChatMessageEditor",
  component: ChatMessageEditor,
  decorators: [
    (Story) => (
      <div className="flex max-w-md flex-col items-end bg-[var(--ra-main-surface-color)] p-4">
        <Story />
      </div>
    ),
  ],
  args: {
    onSubmit: () => true,
    onCancel: () => {},
  },
} satisfies Meta<typeof ChatMessageEditor>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A sent question opened again: Enter sends it afresh, Escape puts it back. */
export const EditingQuestion: Story = {
  args: {
    initialText: "What does the author mean by identity-based habits here?",
  },
};

/** Emptied with no passage attached: there is nothing to send. */
export const EmptiedQuestion: Story = {
  args: {
    initialText: "",
  },
};

/** Emptied but a passage is attached: the passage alone is still a question. */
export const EmptiedWithPassage: Story = {
  args: {
    initialText: "",
    allowEmpty: true,
  },
};
