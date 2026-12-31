import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { Button, ScrollArea } from "@read-aware/ui";
import { Shelf } from "./Shelf";
import type { LibraryBook, ShelfEntry, ShelfSection } from "@/features/library/lib/library-types";

const currentlyReading: LibraryBook[] = [
  {
    id: "1",
    title: "The Master and Margarita",
    author: "Mikhail Bulgakov",
    format: "epub",
    fileName: "the-master-and-margarita.epub",
    mimeType: "application/epub+zip",
    fileSize: 1024,
    coverUrl: null,
    coverStatus: "none",
    coverBlobKey: null,
    coverLocal: false,
    fileLocal: true,
    annotationCount: 0,
    coverVersion: null,
    createdAt: "2026-03-13T00:00:00.000Z",
    updatedAt: "2026-03-13T00:00:00.000Z",
    lastOpenedAt: "2026-03-13T03:00:00.000Z",
    progressPercent: 64,
    readingStatus: "reading",
    starred: true,
    progress: {
      currentLocation: 64,
      totalLocations: 100,
      progressPercent: 64,
      cfi: "epubcfi(/6/2[chapter]!/4/2/6)",
      href: "chapter-6.xhtml",
    },
  },
  {
    id: "2",
    title: "Thinking, Fast and Slow",
    author: "Daniel Kahneman",
    format: "epub",
    fileName: "thinking-fast-and-slow.epub",
    mimeType: "application/epub+zip",
    fileSize: 2048,
    coverUrl: null,
    coverStatus: "none",
    coverBlobKey: null,
    coverLocal: false,
    fileLocal: true,
    annotationCount: 0,
    coverVersion: null,
    createdAt: "2026-03-13T00:00:00.000Z",
    updatedAt: "2026-03-13T00:00:00.000Z",
    lastOpenedAt: "2026-03-13T02:00:00.000Z",
    progressPercent: 23,
    readingStatus: "reading",
    progress: {
      currentLocation: 23,
      totalLocations: 100,
      progressPercent: 23,
      cfi: "epubcfi(/6/2[chapter]!/4/2/6)",
      href: "chapter-3.xhtml",
    },
  },
];

const upNext: LibraryBook[] = [
  {
    id: "3",
    title: "Austerlitz",
    author: "W. G. Sebald",
    format: "epub",
    fileName: "austerlitz.epub",
    mimeType: "application/epub+zip",
    fileSize: 1536,
    coverUrl: null,
    coverStatus: "none",
    coverBlobKey: null,
    coverLocal: false,
    fileLocal: true,
    annotationCount: 0,
    coverVersion: null,
    createdAt: "2026-03-13T00:00:00.000Z",
    updatedAt: "2026-03-13T00:00:00.000Z",
    lastOpenedAt: null,
    progressPercent: 0,
    readingStatus: "unread",
    progress: null,
  },
  {
    id: "4",
    title: "The Structure of Scientific Revolutions",
    author: "Thomas S. Kuhn",
    format: "epub",
    fileName: "the-structure-of-scientific-revolutions.epub",
    mimeType: "application/epub+zip",
    fileSize: 1536,
    coverUrl: null,
    coverStatus: "none",
    coverBlobKey: null,
    coverLocal: false,
    fileLocal: true,
    annotationCount: 0,
    coverVersion: null,
    createdAt: "2026-03-13T00:00:00.000Z",
    updatedAt: "2026-03-13T00:00:00.000Z",
    lastOpenedAt: null,
    progressPercent: 0,
    readingStatus: "unread",
    progress: null,
  },
  {
    id: "5",
    title: "Invisible Cities",
    author: "Italo Calvino",
    format: "epub",
    fileName: "invisible-cities.epub",
    mimeType: "application/epub+zip",
    fileSize: 1536,
    coverUrl: null,
    coverStatus: "none",
    coverBlobKey: null,
    coverLocal: false,
    fileLocal: true,
    annotationCount: 0,
    coverVersion: null,
    createdAt: "2026-03-13T00:00:00.000Z",
    updatedAt: "2026-03-13T00:00:00.000Z",
    lastOpenedAt: null,
    progressPercent: 0,
    readingStatus: "unread",
    progress: null,
  },
  {
    id: "6",
    title: "The Periodic Table",
    author: "Primo Levi",
    format: "epub",
    fileName: "the-periodic-table.epub",
    mimeType: "application/epub+zip",
    fileSize: 1536,
    coverUrl: null,
    coverStatus: "none",
    coverBlobKey: null,
    coverLocal: false,
    fileLocal: true,
    annotationCount: 0,
    coverVersion: null,
    createdAt: "2026-03-13T00:00:00.000Z",
    updatedAt: "2026-03-13T00:00:00.000Z",
    lastOpenedAt: null,
    progressPercent: 0,
    readingStatus: "unread",
    progress: null,
  },
  {
    id: "7",
    title: "Pale Fire",
    author: "Vladimir Nabokov",
    format: "epub",
    fileName: "pale-fire.epub",
    mimeType: "application/epub+zip",
    fileSize: 1536,
    coverUrl: null,
    coverStatus: "none",
    coverBlobKey: null,
    coverLocal: false,
    fileLocal: true,
    annotationCount: 0,
    coverVersion: null,
    createdAt: "2026-03-13T00:00:00.000Z",
    updatedAt: "2026-03-13T00:00:00.000Z",
    lastOpenedAt: null,
    progressPercent: 0,
    readingStatus: "unread",
    progress: null,
  },
];

const finished: LibraryBook[] = [
  {
    id: "8",
    title: "Blindness",
    author: "Jose Saramago",
    format: "epub",
    fileName: "blindness.epub",
    mimeType: "application/epub+zip",
    fileSize: 1536,
    coverUrl: null,
    coverStatus: "none",
    coverBlobKey: null,
    coverLocal: false,
    fileLocal: true,
    annotationCount: 0,
    coverVersion: null,
    createdAt: "2026-03-13T00:00:00.000Z",
    updatedAt: "2026-03-13T00:00:00.000Z",
    lastOpenedAt: "2026-03-13T00:00:00.000Z",
    progressPercent: 100,
    readingStatus: "finished",
    progress: {
      currentLocation: 100,
      totalLocations: 100,
      progressPercent: 100,
      cfi: "epubcfi(/6/2[end]!/4/2/6)",
      href: "epilogue.xhtml",
    },
  },
  {
    id: "9",
    title: "If on a Winter's Night a Traveler",
    author: "Italo Calvino",
    format: "epub",
    fileName: "if-on-a-winters-night-a-traveler.epub",
    mimeType: "application/epub+zip",
    fileSize: 1536,
    coverUrl: null,
    coverStatus: "none",
    coverBlobKey: null,
    coverLocal: false,
    fileLocal: true,
    annotationCount: 0,
    coverVersion: null,
    createdAt: "2026-03-13T00:00:00.000Z",
    updatedAt: "2026-03-13T00:00:00.000Z",
    lastOpenedAt: "2026-03-13T00:00:00.000Z",
    progressPercent: 100,
    readingStatus: "finished",
    progress: {
      currentLocation: 100,
      totalLocations: 100,
      progressPercent: 100,
      cfi: "epubcfi(/6/2[end]!/4/2/6)",
      href: "end.xhtml",
    },
  },
  {
    id: "10",
    title: "The Plague",
    author: "Albert Camus",
    format: "epub",
    fileName: "the-plague.epub",
    mimeType: "application/epub+zip",
    fileSize: 1536,
    coverUrl: null,
    coverStatus: "none",
    coverBlobKey: null,
    coverLocal: false,
    fileLocal: true,
    annotationCount: 0,
    coverVersion: null,
    createdAt: "2026-03-13T00:00:00.000Z",
    updatedAt: "2026-03-13T00:00:00.000Z",
    lastOpenedAt: "2026-03-13T00:00:00.000Z",
    progressPercent: 100,
    readingStatus: "finished",
    progress: {
      currentLocation: 320,
      totalLocations: 320,
      progressPercent: 100,
      cfi: "epubcfi(/6/2[end]!/4/2/6)",
      href: "end.xhtml",
    },
  },
];

const allBooks = [...currentlyReading, ...upNext, ...finished];

// Self-contained fake covers so the collection stacks need no network images.
const fakeCover = (fill: string) =>
  `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='240' height='360'%3E%3Crect width='240' height='360' fill='%23${fill}'/%3E%3C/svg%3E`;

const asEntries = (books: LibraryBook[]): ShelfEntry[] => books.map((book) => ({ kind: "book", book }));

const italianFiction: ShelfEntry = {
  kind: "collection",
  collection: { id: "c1", name: "Italian Fiction", createdAt: "2026-03-13T00:00:00.000Z", lastOpenedAt: null },
  members: ["1c1917", "44403c", "78716c", "a8a29e"].map((fill, index) => ({
    ...allBooks[index],
    id: `c1-${index}`,
    collectionId: "c1",
    coverUrl: fakeCover(fill),
  })),
};
const toRead: ShelfEntry = {
  kind: "collection",
  collection: { id: "c2", name: "To Read in 2026", createdAt: "2026-03-13T00:00:00.000Z", lastOpenedAt: null },
  members: [],
};

const meta: Meta<typeof Shelf> = {
  title: "Interface/Shelf/Shelf",
  component: Shelf,
  parameters: { layout: "padded" },
  args: { onSelect: () => {}, onRemove: () => {} },
};

export default meta;

type Story = StoryObj<typeof Shelf>;

/** The app default: a single unlabeled section in a grid (no status partitioning). */
export const FlatGrid: Story = {
  args: {
    layout: "grid",
    sections: [{ id: "", label: "", entries: asEntries(allBooks) }],
  },
};

/** Grouped by reading status — an opt-in view from the shelf view menu. */
export const GroupedGrid: Story = {
  args: {
    layout: "grid",
    sections: [
      { id: "Currently Reading", label: "Currently Reading", entries: asEntries(currentlyReading) },
      { id: "Up Next", label: "Up Next", entries: asEntries(upNext) },
      { id: "Finished", label: "Finished", entries: asEntries(finished) },
    ],
  },
};

/** The list layout — compact rows with cover thumbnail, title/author, and progress. */
export const ListLayout: Story = {
  args: {
    layout: "list",
    sections: [{ id: "", label: "", entries: asEntries(allBooks) }],
  },
};

/** List layout, grouped by status. */
export const GroupedList: Story = {
  args: {
    layout: "list",
    sections: [
      { id: "Currently Reading", label: "Currently Reading", entries: asEntries(currentlyReading) },
      { id: "Up Next", label: "Up Next", entries: asEntries(upNext) },
      { id: "Finished", label: "Finished", entries: asEntries(finished) },
    ],
  },
};

/** Selection mode: unselected covers dim, checkboxes appear, a few books selected. */
export const SelectionMode: Story = {
  args: {
    layout: "grid",
    sections: [{ id: "", label: "", entries: asEntries(allBooks) }],
    selecting: true,
    selectedIds: new Set(["2", "5", "8"]),
    onToggleSelect: () => {},
  },
};

/** Collections stand among the books, wherever the shelf's order puts them. */
export const WithCollections: Story = {
  args: {
    layout: "grid",
    sections: [
      {
        id: "",
        label: "",
        entries: [
          ...asEntries(allBooks.slice(0, 2)),
          italianFiction,
          ...asEntries(allBooks.slice(2, 6)),
          toRead,
          ...asEntries(allBooks.slice(6)),
        ],
      },
    ],
    onOpenCollection: () => {},
  },
};

/** Imports in flight: pending books render as skeleton placeholders in their sorted slots. */
export const ImportingPending: Story = {
  args: {
    layout: "grid",
    sections: [{ id: "", label: "", entries: asEntries(allBooks) }],
    pendingBookIds: new Set(["4", "6"]),
  },
};

/** One book being opened: its cover shows the quiet opening spinner. */
export const OpeningBook: Story = {
  args: {
    layout: "grid",
    sections: [{ id: "", label: "", entries: asEntries(allBooks) }],
    openingBookId: "1",
  },
};

const THOUSANDS: LibraryBook[] = Array.from({ length: 5_000 }, (_, index) => ({
  ...upNext[0]!,
  id: `many-${index}`,
  title: `Volume ${String(index).padStart(4, "0")}`,
  author: `Author ${String(index % 1_700).padStart(4, "0")}`,
}));
const byAuthor: ShelfSection[] = Array.from({ length: 1_700 }, (_, author) => ({
  id: String(author),
  label: `Author ${String(author).padStart(4, "0")}`,
  entries: THOUSANDS.filter((_, index) => index % 1_700 === author).map((book) => ({ kind: "book", book })),
}));

/** The shelf on the app's scrolling surface, as the window holds it. */
function ScrollingShelf({ sections, layout }: { sections: ShelfSection[]; layout: "grid" | "list" }) {
  const [shown, setShown] = useState(sections);
  return (
    <>
      {/* What a new title does under the title order: the book moves to another row. */}
      <Button
        size="sm"
        onClick={() =>
          setShown(([only, ...rest]) => [
            { ...only!, entries: [...only!.entries.slice(1, 40), only!.entries[0]!, ...only!.entries.slice(40)] },
            ...rest,
          ])
        }
      >
        Move the first book down
      </Button>
      <ScrollArea className="h-[600px]" aria-label="Shelf">
        <Shelf sections={shown} layout={layout} />
      </ScrollArea>
    </>
  );
}

const cards = (element: HTMLElement) => element.querySelectorAll("[data-shelf-entry]").length;
const book = (canvasElement: HTMLElement, title: string) =>
  within(canvasElement).queryByRole("button", { name: `Info about ${title}`, hidden: true });

/** Scrolls the shelf and checks that `title` is in view then, and that few cards exist. */
async function scrollTo(canvasElement: HTMLElement, where: number, title: string) {
  const scroller = within(canvasElement).getByRole("region", { name: "Shelf" });
  scroller.scrollTop = where * scroller.scrollHeight;
  await waitFor(async () => {
    const card = book(canvasElement, title)?.closest("[data-shelf-entry]")?.firstElementChild?.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    if (!card) throw new Error(`${title} is not rendered`);
    await expect(card.bottom).toBeGreaterThan(view.top);
    await expect(card.top).toBeLessThan(view.bottom);
  });
  await expect(cards(canvasElement)).toBeLessThan(300);
}

/** Thousands of books: only the covers around the view exist, each at its place on the whole shelf. */
export const ThousandsOfBooks: Story = {
  render: () => <ScrollingShelf sections={[{ id: "", label: "", entries: asEntries(THOUSANDS) }]} layout="grid" />,
  play: async ({ canvasElement }) => {
    await scrollTo(canvasElement, 0, "Volume 0000");
    await scrollTo(canvasElement, 1, "Volume 4999");
    await scrollTo(canvasElement, 0, "Volume 0000");
  },
};

/** The same in the list, whose rows are as evenly spaced as those of a short shelf. */
export const ThousandsInTheList: Story = {
  render: () => <ScrollingShelf sections={[{ id: "", label: "", entries: asEntries(THOUSANDS) }]} layout="list" />,
  play: async ({ canvasElement }) => {
    await scrollTo(canvasElement, 1, "Volume 4999");
    await scrollTo(canvasElement, 0.5, "Volume 2502");
  },
};

/** What plugins say under the books: every cover keeps the line, so the rows stay even. */
export const WithWords: Story = {
  args: {
    sections: [{ id: "", label: "", entries: asEntries(allBooks) }],
    layout: "grid",
    words: new Map(allBooks.flatMap(({ id }, index) => (index % 3 ? [[id, `${index + 2} h left`] as const] : []))),
  },
};

/** One group of a grouping alone: its heading leads back to all of them. */
export const Narrowed: Story = {
  args: {
    sections: [{ id: "reading", label: "Currently Reading", entries: asEntries(currentlyReading) }],
    layout: "grid",
    narrowed: true,
    onNarrow: () => {},
  },
};

/** Grouped by author, a large shelf is thousands of small sections. */
export const ThousandsOfAuthors: Story = {
  render: () => <ScrollingShelf sections={byAuthor} layout="grid" />,
  play: async ({ canvasElement }) => {
    await scrollTo(canvasElement, 1, "Volume 3399");
    // The card names its author too, so the section's own label is asked for.
    await expect(
      within(canvasElement).getByText("Author 1699", { selector: "[data-shelf-label], [data-shelf-label] *" }),
    ).toBeInTheDocument();
    await scrollTo(canvasElement, 0, "Volume 0000");
  },
};

/** A book that moves out of the rendered rows keeps the dialog the reader has open on it. */
export const MovedWithItsDialogOpen: Story = {
  render: () => <ScrollingShelf sections={[{ id: "", label: "", entries: asEntries(THOUSANDS) }]} layout="list" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    const remove = canvas.getByRole("button", { name: "Remove Volume 0000", hidden: true });
    remove.focus();
    await userEvent.click(remove, { pointerEventsCheck: 0 });
    const dialog = await body.findByRole("dialog", { name: "Remove book?" });
    // The write lands behind the dialog.
    canvas.getByRole("button", { name: "Move the first book down", hidden: true }).click();
    await waitFor(() => expect(book(canvasElement, "Volume 0001")).not.toBeNull());
    await expect(dialog).toBeInTheDocument();
    await expect(dialog).toHaveTextContent("Volume 0000");
  },
};
