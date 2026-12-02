import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import type { TagManagerState } from "../hooks/useTagManager";
import { expectScrollsToEdge, findScroller } from "../../../story-support/surface-edge";
import { TagManagerDialogView } from "./TagManagerDialog";

const manager = (patch: Partial<TagManagerState> = {}): TagManagerState => ({
  tags: [
    { name: "Science fiction", bookCount: 14 },
    { name: "SF", bookCount: 3 },
    { name: "To reread", bookCount: 1 },
    { name: "经典 重读", bookCount: 6 },
  ],
  loadFailure: null,
  retry: () => {},
  busy: null,
  rename: async () => true,
  remove: async () => true,
  ...patch,
});

const meta = {
  title: "Interface/Shelf/TagManagerDialog",
  component: TagManagerDialogView,
  parameters: { layout: "fullscreen" },
  args: { open: true, onClose: () => {}, manager: manager() },
} satisfies Meta<typeof TagManagerDialogView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every tag with how many books carry it; the list scrolls to the dialog's edge. */
export const Tags: Story = {
  play: async ({ canvasElement }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog");
    await expectScrollsToEdge(dialog, await findScroller(dialog));
  },
};

/** Renaming "SF" to another tag's name says the two become one. */
export const RenameMerges: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole("button", { name: /Rename SF/ }));
    const input = await body.findByRole("textbox");
    await userEvent.clear(input);
    await userEvent.type(input, "science fiction");
  },
};

/** Removing asks in place before taking the tag off every book. */
export const ConfirmRemove: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole("button", { name: /Remove To reread/ }));
  },
};

export const Empty: Story = { args: { manager: manager({ tags: [] }) } };

export const LoadFailed: Story = {
  args: {
    manager: manager({ tags: null, loadFailure: { title: "", body: "", retryable: true } as never }),
  },
};
