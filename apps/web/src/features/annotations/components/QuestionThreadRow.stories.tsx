import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { sampleQuestions } from "@/features/shelf/components/book-dialogs.fixtures";
import { QuestionThreadRow } from "./QuestionThreadRow";

const [onPassage, onChapter] = sampleQuestions as [(typeof sampleQuestions)[0], (typeof sampleQuestions)[0]];

const meta = {
  title: "Interface/Annotations/QuestionThreadRow",
  component: QuestionThreadRow,
  args: {
    thread: onPassage,
    onOpen: () => {},
    onDelete: () => {},
  },
  decorators: [
    (Story) => (
      // List-row width, as in the notes panel and the phone drawer.
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof QuestionThreadRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Questions on a passage: the passage, the first question and its answer, and how many followed. */
export const OnAPassage: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/3 questions/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Delete 3 questions" })).toBeInTheDocument();
  },
};

/** A chapter's single question: no passage to quote, and no count for one. */
export const OnAChapter: Story = {
  args: { thread: onChapter },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByText(/questions/)).toBeNull();
    await expect(canvas.getByRole("button", { name: "Delete question" })).toBeInTheDocument();
  },
};
