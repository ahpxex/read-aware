import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { ERR_LIBRARY_BOOK_STORAGE_FULL } from "@read-aware/core";
import { SettingsGroup } from "../components/SettingsGroup";
import { BookStorageRowView } from "./BookStorageRow";
import { bookStorage } from "./book-storage.fixtures";

const GB = 1024 ** 3;
const FOLDER = "D:\\ReadAware Books";

/**
 * Where book files are kept, on Settings → Data & Sync. The state comes from
 * the desktop shell, which also opens the folder dialog, so these stories
 * write it out.
 */
const meta = {
  title: "Interface/Settings/BookStorageRow",
  component: BookStorageRowView,
  parameters: { layout: "padded" },
  args: {
    storage: bookStorage({ books: 1840, bytes: 42 * GB }),
    busy: false,
    onChoose: () => {},
    onReturnToLibrary: () => {},
    onPause: () => {},
    onGiveUp: () => {},
    onReveal: () => {},
  },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-2xl">
        <SettingsGroup title="Storage">
          <Story />
        </SettingsGroup>
      </div>
    ),
  ],
} satisfies Meta<typeof BookStorageRowView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Books in the data folder, where they are until the reader chooses another. */
export const InDataFolder: Story = {};

/** Every book is in the chosen folder. */
export const InChosenFolder: Story = {
  args: { storage: bookStorage({ folder: FOLDER, books: 1840, bytes: 42 * GB }) },
};

/** Books are on their way to the chosen folder; reading goes on meanwhile. */
export const Moving: Story = {
  args: {
    storage: bookStorage(
      { folder: FOLDER, books: 1840, bytes: 42 * GB, waitingBooks: 612, waitingBytes: 14 * GB },
      { moving: true, copiedBytes: 0.2 * GB },
    ),
  },
};

/** The reader paused the move. */
export const Paused: Story = {
  args: {
    storage: bookStorage({
      folder: FOLDER,
      books: 1840,
      bytes: 42 * GB,
      waitingBooks: 612,
      waitingBytes: 14 * GB,
      paused: true,
    }),
  },
};

/** The move stopped because the drive is full. */
export const Full: Story = {
  args: {
    storage: bookStorage(
      { folder: FOLDER, books: 1840, bytes: 42 * GB, waitingBooks: 612, waitingBytes: 14 * GB },
      { problem: ERR_LIBRARY_BOOK_STORAGE_FULL },
    ),
  },
};

/** The drive the books are on is not connected. */
export const Unreachable: Story = {
  args: {
    storage: bookStorage({
      folder: FOLDER,
      reachable: false,
      books: 1840,
      bytes: 42 * GB,
      unreachableBooks: 1840,
      unreachableFolder: FOLDER,
    }),
  },
};

/** What giving up on a lost drive means, before it happens. */
export const GivingUp: Story = {
  ...Unreachable,
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Stop looking for them" }));
    const body = within(canvasElement.ownerDocument.body);
    const dialog = await body.findByRole("dialog", { name: "Stop looking for these files?" });
    // It fades in.
    await waitFor(() => expect(dialog).toBeVisible());
  },
};
