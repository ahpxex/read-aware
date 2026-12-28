import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { NoteExchange } from "@/features/ai";
import type { Note, Observed } from "../lib/annotation-types";
import { NoteCard, type NoteCardProps } from "./NoteCard";

const passage =
  "Every action you take is a vote for the type of person you wish to become. No single instance will transform your beliefs, but as the votes build up, so does the evidence of your new identity.";

const note = (id: string, content: string, createdAt: string, updatedAt = createdAt): Observed<Note> => ({
  id,
  bookId: "atomic-habits",
  type: "note",
  text: passage,
  content,
  cfiRange: "epubcfi(/6/14!/4/2/8,/1:0,/1:182)",
  chapterHref: "ch02.xhtml",
  createdAt,
  updatedAt,
  revision: `ann1:${"0".repeat(63)}1`,
});

const thread: Observed<Note>[] = [
  note(
    "n1",
    "Identity-based habits — tie this back to the introduction's outcome/process/identity layers.",
    "2026-10-02T21:14:00.000Z",
  ),
  note(
    "n2",
    "Re-read after a month: the “vote” framing is what made the morning run stick.\nIt’s about evidence, not willpower.",
    "2026-11-03T07:42:00.000Z",
    "2026-11-03T08:10:00.000Z",
  ),
];

/** The card as the reader drives it: the draft lives outside, edits switch it. */
function Interactive(props: Partial<NoteCardProps> & { notes: Observed<Note>[] }) {
  const [text, setText] = useState(props.text ?? "");
  const [editingId, setEditingId] = useState<string | null>(props.editingId ?? null);
  return (
    <div className="w-[22rem] rounded-surface border border-border bg-[var(--ra-main-surface-color)] p-3 shadow-[0_8px_28px_-10px_rgba(28,25,23,0.35)]">
      <NoteCard
        doneShortcut={["⌘", "Enter"]}
        onDelete={() => {}}
        onDone={() => {}}
        {...props}
        text={text}
        onTextChange={setText}
        editingId={editingId}
        onEdit={(next) => {
          setEditingId(next?.id ?? null);
          setText(next?.content ?? "");
        }}
      />
    </div>
  );
}

/**
 * A passage's notes, beside the passage. No title and no Save: closing the
 * card — Done, ⌘↩, Escape, a tap on the page — saves what was written; an
 * emptied note is kept (Delete deletes). Each note is dated, and the field
 * below adds another.
 */
const meta = {
  title: "Interface/Annotations/NoteCard",
  component: Interactive,
  args: { notes: [] },
} satisfies Meta<typeof Interactive>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The first note on a passage: just the field, focused. */
export const FirstNote: Story = {
  play: async ({ canvasElement }) => {
    const field = within(canvasElement).getByRole("textbox", { name: "Your note" });
    await waitFor(() => expect(field).toHaveFocus());
  },
};

/** Notes already written, each dated (one edited since); the field adds another. */
export const AddingToNotes: Story = {
  args: { notes: thread },
};

/** One note opened for editing in its place; the others stay as they are. */
export const EditingOne: Story = {
  args: { notes: thread },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const edit = canvas.getAllByRole("button", { name: "Edit note" })[0]!;
    await userEvent.click(edit);
    const field = await canvas.findByRole("textbox", { name: "Your note" });
    await waitFor(() => expect(field).toHaveValue(thread[0]!.content));
    await expect(canvas.getByRole("button", { name: "Add another note" })).toBeVisible();
  },
};

/** Saving: Done waits for the write. */
export const Saving: Story = {
  args: { notes: thread, text: "One more thought", isSaving: true },
};

/** On a phone the card is a sheet over the page, so it quotes the passage. */
export const WithPassage: Story = {
  args: { notes: thread.slice(0, 1), passage },
  globals: { viewport: { value: "mobile1", isRotated: false } },
};

/**
 * The book was removed on another device while this note was being written:
 * the card keeps the text and says it can be saved by keeping the book, or
 * discarded. Closing it does not save; Discard is the way out.
 */
export const HeldByRemoval: Story = {
  args: { notes: [], text: "Litany against fear", held: { onDiscard: () => {} } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const field = canvas.getByRole("textbox", { name: "Your note" });
    await expect(field).toHaveValue("Litany against fear");
    await expect(field).toHaveAccessibleDescription(
      "The book was removed. Keep it on this device to save this note, or discard the note.",
    );
    await expect(canvas.getByRole("button", { name: "Discard note" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Done" })).toBeNull();
  },
};

const asked = (id: string, question: string, answer: string, at: string) => ({
  question: { id: `${id}-q`, role: "user" as const, content: question, createdAt: at },
  answers: [{ id: `${id}-a`, role: "assistant" as const, content: answer, createdAt: at }],
});
const askedFirst = asked(
  "x1",
  "Isn't this just positive thinking?",
  "No: Clear's point is about **evidence**. Each repetition is a small proof, and beliefs follow the proof rather than the other way round.",
  "2026-10-15T12:30:00.000Z",
);

/**
 * Questions asked about the passage join its notes: one thread, by when each
 * was written. A question shows the reader's words and the answer, with the
 * reader's marks on it; deleting one deletes it from the conversation, and
 * what is written can go on with it.
 */
export const WithQuestions: Story = {
  args: {
    notes: thread,
    exchanges: [
      {
        id: "x1-q",
        askedAt: askedFirst.question.createdAt,
        body: (
          <NoteExchange
            exchange={askedFirst}
            marks={
              new Map([
                [
                  "x1-a",
                  [
                    {
                      id: "m1",
                      conversationId: "atomic-habits",
                      messageId: "x1-a",
                      quote: "beliefs follow the proof",
                      prefix: "Each repetition is a small proof, and ",
                      suffix: " rather than the other way round.",
                      start: 0,
                      color: "yellow" as const,
                      style: "highlight" as const,
                      createdAt: askedFirst.question.createdAt,
                    },
                  ],
                ],
              ])
            }
          />
        ),
        onDelete: () => {},
      },
    ],
    talk: { onTalk: () => {}, disabled: false },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // Between the two notes, by date: the first note, the question, the later note.
    const items = canvas.getAllByRole("listitem");
    await expect(items).toHaveLength(3);
    await expect(items[1]).toHaveTextContent("Isn't this just positive thinking?");
    await expect(canvas.getByRole("button", { name: "Delete question" })).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "Talk it over" })).toBeVisible();
  },
};
