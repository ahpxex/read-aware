import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import type { InstalledPlugin } from "@/features/plugins";
import type { PluginFolder } from "@/platform/plugin-folders";
import { PluginFoldersGroup } from "./PluginFoldersGroup";

const plugin: InstalledPlugin = {
  manifest: {
    id: "story-folder-notes",
    name: "Notes in a Folder",
    version: "1.0.0",
    schemaVersion: 1,
    requires: {},
    permissions: ["service:folders", "annotations:read"],
  },
  enabled: true,
};

/** This device's folders, for one story. */
function handedOver(...folders: PluginFolder[]) {
  let held = folders;
  return {
    list: async () => held,
    takeBack: async (_pluginId: string, id: string) => {
      held = held.filter((folder) => folder.id !== id);
    },
  };
}

/**
 * The folders the reader handed to a plugin, on its page in Settings. It shows
 * only once the plugin has one; the plugin itself asks for them.
 */
const meta = {
  title: "Interface/Settings/PluginFoldersGroup",
  component: PluginFoldersGroup,
  args: { plugin },
} satisfies Meta<typeof PluginFoldersGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OneFolder: Story = {
  args: { access: handedOver({ id: "a", name: "Reading", path: "/Users/reader/Notes/Reading", state: "available" }) },
};

/** Moved, on a disk that is away, or closed to the app by the system: each row says which. */
export const OutOfReach: Story = {
  args: {
    access: handedOver(
      { id: "a", name: "Reading", path: "/Volumes/Backup/Notes/Reading", state: "missing" },
      { id: "b", name: "Documents", path: "/Users/reader/Documents", state: "denied" },
    ),
  },
};

/** A phone does not always tell where a folder is. */
export const WithoutPath: Story = {
  args: { access: handedOver({ id: "a", name: "Reading", path: null, state: "available" }) },
};

export const LoadFailed: Story = {
  args: {
    access: {
      list: async () => {
        throw new Error("story");
      },
      takeBack: async () => {},
    },
  },
};

/** Taking one back drops its row, and the last one the group. */
export const TakingBack: Story = {
  // A fresh pair each time the story runs.
  render: (args) => (
    <PluginFoldersGroup
      {...args}
      access={handedOver(
        { id: "a", name: "Reading", path: "/Users/reader/Notes/Reading", state: "available" },
        { id: "b", name: "Archive", path: "/Users/reader/Archive", state: "available" },
      )}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: "Take back Reading" }));
    await waitFor(() => expect(canvas.queryByText("Reading")).toBeNull());
    await expect(canvas.getByText("Archive")).toBeVisible();
  },
};
