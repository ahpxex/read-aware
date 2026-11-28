import type { Meta, StoryObj } from "@storybook/react-vite";
import type { LibraryBook } from "../../library/lib/library-types";
import { BooksEditDialog } from "./BooksEditDialog";

const book = (id: string, patch: Partial<LibraryBook>): LibraryBook => ({
  id,
  title: "Untitled",
  author: "Frank Herbert",
  format: "epub",
  fileName: `${id}.epub`,
  mimeType: "application/epub+zip",
  fileSize: 1024,
  coverStatus: "none",
  coverBlobKey: null,
  coverLocal: false,
  fileLocal: true,
  annotationCount: 0,
  coverVersion: null,
  coverUrl: null,
  createdAt: "2026-03-13T00:00:00.000Z",
  updatedAt: "2026-03-13T00:00:00.000Z",
  lastOpenedAt: null,
  progressPercent: 0,
  readingStatus: "unread",
  progress: null,
  starred: false,
  ...patch,
});

const dune = [
  book("1", { title: "Dune", series: "Dune", tags: ["Science fiction", "Classics"] }),
  book("2", { title: "Dune Messiah", series: "Dune", tags: ["Science fiction"] }),
  book("3", { title: "Children of Dune", series: "Dune", tags: ["Science fiction", "To reread"] }),
];

/**
 * In the browser shell the dialog has no store: tag suggestions stay empty
 * and Save only exercises the form.
 */
const meta = {
  title: "Interface/Shelf/BooksEditDialog",
  component: BooksEditDialog,
  parameters: { layout: "fullscreen" },
  args: { open: true, books: dune, onClose: () => {}, onSaved: () => {} },
} satisfies Meta<typeof BooksEditDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Three books of one series: the shared author and series show as what is kept. */
export const OneSeries: Story = {};

/** Books with nothing in common and no tags: every field keeps each book's own value. */
export const Mixed: Story = {
  args: {
    books: [
      book("a", { title: "Walden", author: "Henry David Thoreau" }),
      book("b", { title: "Middlemarch", author: "George Eliot" }),
    ],
  },
};
