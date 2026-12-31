import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import type { LibraryBook } from "@/features/library";
import type { MarksFilter } from "@/features/reader/runtime";
import {
  book as paleFire,
  chapters,
  sampleMarks,
  sampleQuestions,
} from "@/features/shelf/components/book-dialogs.fixtures";
import { groupMarksByBook } from "../lib/marks-by-book";
import { PageTitleSlot } from "@/features/navigation/components/PageTitle";
import type { Highlight, Note } from "../lib/annotation-types";
import { AnnotationsWorkspaceView, type AnnotationsWorkspaceViewProps } from "./AnnotationsWorkspaceView";
import { expectScrollsToEdge, findScroller, textStart } from "@/story-support/surface-edge";

const walden: LibraryBook = {
  ...paleFire,
  id: "book-walden",
  title: "Walden",
  author: "Henry David Thoreau",
  coverUrl:
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='240' height='360'%3E%3Crect width='240' height='360' fill='%2365704a'/%3E%3Ctext x='20' y='52' fill='%23f5f1e8' font-family='Georgia' font-size='24'%3EWalden%3C/text%3E%3C/svg%3E",
};
const waldenMarks: (Highlight | Note)[] = [
  {
    id: "w1",
    bookId: walden.id,
    type: "highlight",
    color: "green",
    style: "underline",
    cfiRange: "epubcfi(/6/8!/4[w1])",
    chapterHref: "economy.xhtml",
    text: "The mass of men lead lives of quiet desperation.",
    createdAt: "2026-07-03T08:00:00.000Z",
    updatedAt: "2026-07-03T08:00:00.000Z",
  },
  {
    id: "w2",
    bookId: walden.id,
    type: "note",
    cfiRange: "epubcfi(/6/10!/4[w2])",
    chapterHref: "where-i-lived.xhtml",
    text: "I went to the woods because I wished to live deliberately.",
    content: "Pair with the Foreword of Pale Fire — two retreats, opposite reasons.",
    createdAt: "2026-07-01T08:00:00.000Z",
    updatedAt: "2026-07-01T08:00:00.000Z",
  },
];
/** A book removed from the library since; its marks stay. */
const removedMark: Highlight = {
  id: "r1",
  bookId: "book-gone",
  type: "highlight",
  color: "yellow",
  cfiRange: "epubcfi(/6/2!/4[r1])",
  chapterHref: null,
  text: "A passage from a book no longer on the shelf.",
  createdAt: "2026-05-01T08:00:00.000Z",
  updatedAt: "2026-05-01T08:00:00.000Z",
};
const library = [paleFire, walden];
const allBooks = groupMarksByBook([...sampleMarks, ...waldenMarks, removedMark], library);

/** The page as the container drives it: selection, filter and search live outside. */
function Interactive(props: Partial<AnnotationsWorkspaceViewProps>) {
  const [selectedBookId, setSelectedBookId] = useState<string | null>(props.selectedBookId ?? null);
  const [filter, setFilter] = useState<MarksFilter>(props.filter ?? "all");
  const [query, setQuery] = useState(props.query ?? "");
  const [searchOpen, setSearchOpen] = useState(props.searchOpen ?? false);
  return (
    <div className="h-[40rem] w-full bg-[var(--ra-main-surface-color)]">
      {props.titleInHeader && (
        <div className="flex h-12 items-center px-5">
          <PageTitleSlot page="annotations" wide={searchOpen} />
        </div>
      )}
      <AnnotationsWorkspaceView
        books={allBooks}
        isLoading={false}
        loadFailed={false}
        onRetry={() => {}}
        chapters={selectedBookId === paleFire.id ? chapters : []}
        onOpenPassage={() => {}}
        onDelete={() => {}}
        questions={{ onOpen: () => {}, onDelete: () => {} }}
        onImport={() => {}}
        onExport={() => {}}
        {...props}
        selectedBookId={selectedBookId}
        onSelectBook={setSelectedBookId}
        filter={filter}
        onFilterChange={setFilter}
        query={query}
        onQueryChange={setQuery}
        searchOpen={searchOpen}
        onCloseSearch={() => {
          setQuery("");
          setSearchOpen(false);
        }}
      />
    </div>
  );
}

/**
 * Every book's highlights and notes on one page. The marked books run down
 * the left edge, most recently marked first, each with its count; the marks
 * take the same filters and search as a book's details, listed by book. A
 * book's heading narrows the page to it.
 */
const meta = {
  title: "Interface/Annotations/AnnotationsWorkspace",
  component: Interactive,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof Interactive>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Every book, grouped by book; a removed book keeps its marks under "Removed
 * book". The list scrolls the section's whole width, its scrollbar at the
 * window's edge, while its column stays under the filters.
 */
export const AllBooks: Story = {
  play: async ({ canvasElement }) => {
    const section = within(canvasElement).getByRole("region", { name: "All books" });
    const list = await findScroller(section);
    await expectScrollsToEdge(section, list);
    const filters = list.previousElementSibling!;
    await expect(Math.abs(textStart(list) - filters.getBoundingClientRect().left)).toBeLessThan(1);
  },
};

/** One book, grouped by its chapters, as its details dialog lists them. */
export const OneBook: Story = {
  args: { selectedBookId: paleFire.id },
};

/** Choosing a book in the list narrows the marks to it, by chapter. */
export const ChoosingABook: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(within(canvas.getByRole("navigation")).getByRole("button", { name: /^Walden/ }));
    await expect(canvas.getByRole("heading", { level: 2 })).toHaveTextContent("Walden");
    await expect(canvas.queryByText(/waxwing/)).toBeNull();
  },
};

/**
 * A book whose last mark was just deleted: still in the library, so the page
 * stays on it under its own title, and it keeps its row with no marks.
 */
export const BookWithNoMarksLeft: Story = {
  args: {
    books: groupMarksByBook([...sampleMarks, removedMark], library),
    selectedBookId: walden.id,
    selectedBook: walden,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("heading", { level: 2 })).toHaveTextContent("Walden");
    const nav = within(canvas.getByRole("navigation"));
    await expect(nav.getByRole("button", { name: /^Walden/ })).toHaveAttribute("aria-current", "true");
    await expect(canvas.getByRole("button", { name: "Export notes" })).toBeDisabled();
  },
};

/**
 * The questions asked about a book are notes on it: a passage's beside its
 * marks, a chapter's under the chapter, each summed up by its first question
 * and answer. The notes filter counts them.
 */
export const WithQuestions: Story = {
  args: {
    books: groupMarksByBook([...sampleMarks, ...sampleQuestions], library),
    selectedBookId: paleFire.id,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("Who is speaking in this opening line?")).toBeVisible();
    await expect(canvas.getByText("Is Kinbote a reliable narrator?")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: /^Highlights/ }));
    await expect(canvas.queryByText("Is Kinbote a reliable narrator?")).toBeNull();
  },
};

/** The questions could not be read: the marks still list, under the error. */
export const QuestionsFailed: Story = {
  args: {
    questions: {
      failure: { body: "The questions couldn't be read.", retryable: true },
      onRetry: () => {},
      onOpen: () => {},
      onDelete: () => {},
    },
  },
};

/** Searching across every book; the counts stay the books' own. */
export const Searching: Story = {
  args: { query: "woods" },
};

/** Nothing marked yet. */
export const Empty: Story = {
  args: { books: [] },
};

/** Still reading: the counts are unknown, not zero. */
export const Loading: Story = {
  args: { books: [], isLoading: true },
};

/** The read failed: an error with a retry, never "nothing marked". */
export const Failed: Story = {
  args: { books: [], loadFailed: true, loadErrorCode: "annotations/observation-failed" },
};

/** On a phone the book list becomes a menu above the marks. */
export const Phone: Story = {
  globals: { viewport: { value: "mobile1", isRotated: false } },
};

/**
 * With the navigation at the bottom, the page's title in the header is that
 * menu and the filters in one: a kind of mark across every book, or a book
 * with all of its marks. The page is the list alone.
 */
export const PhoneTitleInHeader: Story = {
  globals: Phone.globals,
  args: { titleInHeader: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = await canvas.findByRole("combobox", { name: "Show" });
    await expect(title).toHaveTextContent("All notes");
    const choose = async (name: RegExp) => {
      await userEvent.click(title);
      await userEvent.click(within(document.body).getByRole("option", { name }));
    };
    await choose(/^Highlights/);
    await expect(canvas.queryByText(/live deliberately/)).toBeNull();
    await choose(/^Walden/);
    await expect(title).toHaveTextContent("Walden");
    await expect(canvas.getByText(/live deliberately/)).toBeVisible();
    await expect(canvas.queryByText(/waxwing/)).toBeNull();
    await userEvent.click(title);
  },
};

/** The header's search in the title's place; it says where it looks when that is not everywhere. */
export const PhoneSearchInHeader: Story = {
  globals: Phone.globals,
  args: { titleInHeader: true, searchOpen: true, selectedBookId: walden.id, selectedBook: walden },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const field = await canvas.findByRole("searchbox", { name: "Search highlights and notes" });
    await expect(field).toHaveAttribute("placeholder", "Search in Walden");
    await userEvent.type(field, "deliberately");
    await expect(canvas.queryByText(/quiet desperation/)).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Close search" }));
    await expect(canvas.getByRole("combobox", { name: "Show" })).toHaveTextContent("Walden");
    await expect(canvas.getByText(/quiet desperation/)).toBeVisible();
  },
};
