import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import type { ChatMessage } from "../lib/chat-types";
import { conversationNotes } from "../lib/conversation-notes";
import { loadAnswerMarks, markAnswer, saveConversation } from "../lib/conversation-store";
import { questionThread } from "../lib/question-threads";
import { BookChatProvider } from "./BookChatProvider";
import { PlaceThread } from "./PlaceThread";

const BOOK = "book-pale-fire-notes";
const passage = {
  kind: "selection" as const,
  text: "I was the shadow of the waxwing slain by the false azure in the windowpane.",
  cfiRange: "epubcfi(/6/4!/4[q1])",
  chapterHref: "poem.xhtml",
};
const at = (minute: number) => `2026-12-12T09:${String(minute).padStart(2, "0")}:00.000Z`;
const messages: ChatMessage[] = [
  { id: "q1", role: "user", content: "Whose shadow is it?", createdAt: at(1), attachments: [passage] },
  {
    id: "a1",
    role: "assistant",
    content:
      "Shade's own. He opens by imagining himself as the bird that struck the glass, and then as what **lived on** in the reflected sky.",
    createdAt: at(2),
  },
  {
    id: "q2",
    role: "user",
    content: "Does Kinbote read it that way?",
    createdAt: at(5),
    attachments: [passage, { kind: "quote", text: "lived on in the reflected sky", messageId: "a1" }],
  },
  {
    id: "a2",
    role: "assistant",
    content:
      "No. His note turns at once to the waxwing on the Zemblan arms, which tells you more about him than about the line.",
    createdAt: at(6),
  },
  { id: "q3", role: "user", content: "Sum up the first canto.", createdAt: at(9), chapterHref: "poem.xhtml" },
  { id: "a3", role: "assistant", content: "A childhood, and the first fits.", createdAt: at(10) },
];
const [onPassage, onChapter] = conversationNotes(BOOK, messages).map(questionThread) as [
  ReturnType<typeof questionThread>,
  ReturnType<typeof questionThread>,
];

/**
 * One place's part of the book's conversation, as the notes panel opens it in
 * place of its list: the passage, which leads to its page, what was said about
 * it, and a composer that goes on there. The chat panel shows the same turns.
 */
const meta = {
  title: "Interface/AI/PlaceThread",
  component: PlaceThread,
  parameters: { layout: "centered" },
  loaders: [
    async () => {
      await saveConversation(BOOK, messages);
      if ((await loadAnswerMarks(BOOK)).length === 0)
        await markAnswer({
          conversationId: BOOK,
          messageId: "a2",
          quote: "the waxwing on the Zemblan arms",
          prefix: "His note turns at once to ",
          suffix: ", which tells you",
          start: 30,
          color: "green",
          style: "highlight",
        });
      return {};
    },
  ],
  decorators: [
    (Story) => (
      <BookChatProvider bookId={BOOK} bookTitle="Pale Fire">
        {/* The docked notes panel's width. */}
        <div className="h-[36rem] w-72 bg-[var(--ra-main-surface-color)]">
          <Story />
        </div>
      </BookChatProvider>
    ),
  ],
  args: { thread: onPassage, chapterLabel: "Pale Fire", onBack: fn(), onShowPassage: fn() },
} satisfies Meta<typeof PlaceThread>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Questions about a passage: it heads the thread, and pressing it goes to its page. */
export const OnAPassage: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Whose shadow is it?")).toBeInTheDocument();
    await expect(canvas.queryByText("Sum up the first canto.")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: /shadow of the waxwing/ }));
    await expect(args.onShowPassage).toHaveBeenCalledWith(passage.cfiRange);
    await userEvent.click(canvas.getByRole("button", { name: "All notes" }));
    await expect(args.onBack).toHaveBeenCalled();
  },
};

/** A chapter's questions: the chapter heads them, with no page of its own to go to. */
export const OnAChapter: Story = {
  args: { thread: onChapter },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Sum up the first canto.")).toBeVisible();
    await expect(canvas.getByText("Pale Fire")).toBeVisible();
  },
};
