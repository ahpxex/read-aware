import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { sampleQuestions } from "@/features/shelf/components/book-dialogs.fixtures";
import { AnswerMarkRow } from "./AnswerMarkRow";

const meta = {
  title: "Interface/Annotations/AnswerMarkRow",
  component: AnswerMarkRow,
  args: {
    mark: {
      type: "answer-mark",
      id: "m1",
      thread: sampleQuestions[0]!,
      messageId: "passage-a",
      question: sampleQuestions[0]!.question,
      text: "the poem and its commentary tell two different stories",
      color: "green",
      createdAt: "2026-12-12T09:00:00.000Z",
    },
    onOpen: fn(),
    onDelete: fn(),
  },
  decorators: [
    (Story) => (
      // List-row width, as in the notes panel and the phone drawer.
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AnswerMarkRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Words marked in an answer: the words by a rule in the mark's color, over the question. */
export const Default: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: /two different stories/ }));
    await expect(args.onOpen).toHaveBeenCalledWith(args.mark);
    await expect(canvas.getByRole("button", { name: "Delete" })).toBeInTheDocument();
  },
};
