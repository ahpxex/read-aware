import type { Meta, StoryObj } from "@storybook/react-vite";
import { ScrollArea } from "@read-aware/ui";
import { expect, waitFor } from "storybook/test";
import type { Annotation } from "@/features/annotations";
import type { TocEntry } from "../lib/reader-types";
import { ReaderNotesList } from "./ReaderNotesList";

const toc: TocEntry[] = [
  { id: "t1", href: "foreword.xhtml", label: "Foreword", depth: 0, spineIndex: 0 },
  { id: "t2", href: "poem.xhtml", label: "Pale Fire: A Poem in Four Cantos", depth: 0, spineIndex: 1 },
  { id: "t3", href: "commentary.xhtml", label: "Commentary", depth: 0, spineIndex: 2 },
];

let seq = 0;
function highlight(chapterHref: string | null, text: string): Annotation {
  seq += 1;
  return {
    id: `h${seq}`,
    bookId: "book-1",
    type: "highlight",
    color: (["yellow", "green", "blue", "pink"] as const)[seq % 4],
    cfiRange: `epubcfi(/6/${seq}!/4/2)`,
    chapterHref,
    text,
    createdAt: "2026-06-20T10:00:00.000Z",
    updatedAt: "2026-06-20T10:00:00.000Z",
  };
}

function note(chapterHref: string | null, text: string, content: string): Annotation {
  seq += 1;
  return {
    id: `n${seq}`,
    bookId: "book-1",
    type: "note",
    content,
    cfiRange: `epubcfi(/6/${seq}!/4/2)`,
    chapterHref,
    text,
    createdAt: "2026-06-21T10:00:00.000Z",
    updatedAt: "2026-06-21T10:00:00.000Z",
  };
}

const annotations: Annotation[] = [
  highlight("poem.xhtml", "I was the shadow of the waxwing slain"),
  note("poem.xhtml", "by the false azure in the windowpane", "The mirror image again."),
  highlight("commentary.xhtml", "There is a very loud amusement park right in front of my present lodgings."),
  note(
    "foreword.xhtml",
    "I have no desire to twist and batter an unambiguous apparatus criticus",
    "Kinbote protesting too much.",
  ),
];

/**
 * The notes view of the reader's side panel: bookmarks, highlights and notes
 * in one list, grouped by chapter in reading order. Rendered at the panel's width.
 */
const meta = {
  title: "Interface/Reader/ReaderNotesList",
  component: ReaderNotesList,
  parameters: { layout: "centered" },
  decorators: [
    (Story) => (
      <div className="h-[32rem] w-72 overflow-y-auto bg-[var(--ra-main-surface-color)]">
        <Story />
      </div>
    ),
  ],
  args: {
    annotations,
    tocEntries: toc,
    onNavigate: () => {},
    onDelete: () => {},
    bookmarks: {
      bookmarks: [
        {
          id: "b1",
          bookId: "book-1",
          name: "Canto Two",
          kind: "location",
          target: { contentVersion: "v1", href: "poem.xhtml" },
          chapterHref: "poem.xhtml",
          createdAt: "2026-06-22T10:00:00.000Z",
          updatedAt: "2026-06-22T10:00:00.000Z",
        },
      ],
      failed: false,
      onOpen: () => {},
      onRename: async () => true,
      onRemove: () => {},
    },
  },
} satisfies Meta<typeof ReaderNotesList>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Highlights and notes across three chapters, in TOC order. */
export const Grouped: Story = {};

/** Everything in one chapter — a single group, still labelled. */
export const SingleChapter: Story = {
  args: {
    annotations: [
      highlight("poem.xhtml", "A system of cells interlinked within cells interlinked"),
      highlight("poem.xhtml", "within one stem"),
    ],
  },
};

/**
 * Marks whose chapter isn't in the TOC (a stale href, a book whose TOC didn't
 * parse) fall into a trailing unlabelled group rather than disappearing.
 */
export const UngroupedRemainder: Story = {
  args: {
    annotations: [
      highlight("poem.xhtml", "I was the shadow of the waxwing slain"),
      highlight("orphan.xhtml", "A mark whose chapter is not in the table of contents"),
      highlight(null, "A mark with no chapter at all"),
    ],
  },
};

/** No marks yet: the empty line, not a bare panel. */
export const Empty: Story = {
  args: { annotations: [] },
};

/** A long list scrolls inside the panel's height cap. */
export const ManyMarks: Story = {
  args: {
    annotations: Array.from({ length: 30 }, (_, i) =>
      i % 3 === 0
        ? note("commentary.xhtml", `Marked passage number ${i + 1}`, `A note about passage ${i + 1}.`)
        : highlight(i % 2 === 0 ? "poem.xhtml" : "commentary.xhtml", `Marked passage number ${i + 1}`),
    ),
  },
};

/** Long quoted passages and long chapter labels, the layout's worst case. */
export const LongText: Story = {
  args: {
    tocEntries: [
      {
        ...toc[1],
        label: "Pale Fire: A Poem in Four Cantos, with the Commentary and Index Following",
      },
    ],
    annotations: [
      highlight(
        "poem.xhtml",
        "I was the shadow of the waxwing slain by the false azure in the windowpane; I was the smudge of ashen fluff — and I lived on, flew on, in the reflected sky.",
      ),
    ],
  },
};

/** Thousands of marks: only those near the viewport are on the page, and a chapter's name still pins over them. */
export const ThousandsOfMarks: Story = {
  args: {
    annotations: Array.from({ length: 3000 }, (_, i) =>
      highlight(i % 2 === 0 ? "poem.xhtml" : "commentary.xhtml", `Marked passage number ${i + 1}`),
    ),
  },
  render: (args) => (
    <ScrollArea className="h-full">
      <ReaderNotesList {...args} />
    </ScrollArea>
  ),
  play: async ({ canvas, canvasElement }) => {
    await waitFor(() => expect(canvas.getAllByText(/^“?Marked passage/).length).toBeGreaterThan(3));
    await expect(canvas.getAllByText(/Marked passage/).length).toBeLessThan(60);
    const surface = canvasElement.querySelector(".ra-scrollarea")!;
    surface.scrollTop = surface.scrollHeight;
    await waitFor(() => expect(canvas.getByText(/Marked passage number 3000/)).toBeVisible());
    const chapter = canvas.getByText("Commentary").getBoundingClientRect();
    await expect(Math.round(chapter.top)).toBe(Math.round(surface.getBoundingClientRect().top));
  },
};
