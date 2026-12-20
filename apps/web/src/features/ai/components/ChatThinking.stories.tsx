import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChatThinking, ChatThinkingTail } from "./ChatThinking";

// Long enough to overflow the streaming tail's max-h-24 window — that's what
// arms the top fade mask. Models write their reasoning in Markdown (a bold
// heading per step is common), and it renders as such.
const LONG_THOUGHT = [
  "**Weighing the reader's angle**\n\nThe reader is asking about identity-based habits in chapter 2.",
  "Their highlights cluster around the voting metaphor, so the answer should start there rather than re-explaining the habit loop from chapter 1.",
  "They prefer primary sources — quote the author's own framing, then connect it to the deliberate-practice passage they marked last week.",
  "I should check long-term memory for their stated reading goal before committing to an angle.",
].join(" ");

const meta = {
  title: "Interface/AI/ChatThinking",
  component: ChatThinking,
  decorators: [
    (Story) => (
      <div className="max-w-md bg-[var(--ra-main-surface-color)] p-4">
        <Story />
      </div>
    ),
  ],
  args: { text: LONG_THOUGHT },
} satisfies Meta<typeof ChatThinking>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Settled: the "Thought process" disclosure glides open and shut. */
export const Settled: Story = {};

/** Mid-stream: the live, bottom-anchored tail, its top fading once it overflows. */
export const StreamingTail: Story = {
  render: (args) => <ChatThinkingTail text={args.text} />,
};

/** A short streaming thought: no overflow yet, so no fade mask on the first lines. */
export const StreamingTailShort: Story = {
  render: () => <ChatThinkingTail text="Checking the reader's highlights before answering." />,
};
