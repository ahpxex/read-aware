import type { Meta, StoryObj } from "@storybook/react-vite";
import type { Collection, LibraryBook } from "@/features/library/lib/library-types";
import { Books, ChartLineUp, ChatCircleDots, Notebook } from "@phosphor-icons/react";
import type { CommandContext, CommandDestination } from "../lib/build-commands";
import { expect, screen, userEvent } from "storybook/test";
import { CommandPalette } from "./CommandPalette";

const noop = () => {};

const base: LibraryBook = {
  id: "1",
  title: "Untitled",
  author: "Unknown author",
  format: "epub",
  fileName: "book.epub",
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
};

const books: LibraryBook[] = [
  {
    ...base,
    id: "1",
    title: "The Master and Margarita",
    author: "Mikhail Bulgakov",
    fileName: "the-master-and-margarita.epub",
    lastOpenedAt: "2026-07-06T09:00:00.000Z",
    progressPercent: 64,
    readingStatus: "reading",
    collectionId: "c1",
  },
  {
    ...base,
    id: "2",
    title: "Thinking, Fast and Slow",
    author: "Daniel Kahneman",
    fileName: "thinking-fast-and-slow.epub",
    lastOpenedAt: "2026-07-01T20:00:00.000Z",
    progressPercent: 23,
    readingStatus: "reading",
  },
  {
    ...base,
    id: "3",
    title: "Invisible Cities",
    author: "Italo Calvino",
    fileName: "invisible-cities.epub",
    collectionId: "c2",
  },
  {
    ...base,
    id: "4",
    title: "The Periodic Table",
    author: "Primo Levi",
    format: "pdf",
    fileName: "the-periodic-table.pdf",
    mimeType: "application/pdf",
  },
];

const collections: Collection[] = [
  { id: "c1", name: "Russian classics", createdAt: "2026-05-01T00:00:00.000Z", lastOpenedAt: null },
  { id: "c2", name: "To read next", createdAt: "2026-06-12T00:00:00.000Z", lastOpenedAt: null },
];

/** The pages "Go to" offers — in the app, every destination the menus know. */
const destinations: CommandDestination[] = [
  { id: "core:library", topNav: "shelf", title: "Library", icon: <Books size={16} />, hostCommand: { id: "go-shelf" } },
  {
    id: "core:agent",
    topNav: "agent",
    title: "Agent",
    icon: <ChatCircleDots size={16} />,
    hostCommand: { id: "go-context" },
  },
  { id: "core:annotations", topNav: "annotations", title: "Notes", icon: <Notebook size={16} />, open: noop },
  {
    id: "core:stats",
    topNav: "stats",
    title: "Stats",
    icon: <ChartLineUp size={16} />,
    hostCommand: { id: "go-stats" },
  },
];

/** Shelf-at-rest context: default view, two collections, a small library. */
const ctx: CommandContext = {
  activeTopNav: "shelf",
  destinations,
  readingBookId: null,
  shelfView: { layout: "grid", group: "none", sort: "recent" },
  collections,
  books,
  importBook: noop,
  importFolder: noop,
};

const meta = {
  title: "Interface/Command/CommandPalette",
  component: CommandPalette,
  parameters: { layout: "fullscreen" },
  args: {
    isOpen: true,
    onClose: () => {},
    ctx,
    executeHost: async (request) => ({ commandId: request.id, status: "completed", completed: ["workspace"] }),
  },
} satisfies Meta<typeof CommandPalette>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The empty-query default: sections in fixed order — navigation, shelf
    controls, both collections, and the most recently opened books. */
export const Default: Story = {};

/** The same global palette while a book is open. Library remains available as
    a destination even though it is still the app's last top-level route. */
export const WhileReading: Story = {
  args: {
    ctx: { ...ctx, readingBookId: books[0].id },
  },
};

/** Something typed: what matches of the books, the commands and the settings, each
    under its own heading. What the store finds (notes, chats, the books' own
    words) is not there without the app. */
export const Typed: Story = {
  play: async () => {
    await userEvent.type(await screen.findByRole("combobox"), "page");
    await expect(await screen.findByRole("group", { name: "Settings" })).toBeVisible();
    await expect(screen.getByRole("option", { name: /^Page Color/ })).toBeVisible();
  },
};
