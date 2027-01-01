import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect } from "react";
import { askToDelete, type PluginDeletion } from "../state/deletion-consent";
import { PluginDeletionDialog } from "./PluginDeletionDialog";

/** Asks as a plugin's command does, and goes with the story. */
function Asking(deletion: PluginDeletion) {
  useEffect(() => {
    const plugin = new AbortController();
    // A story has no use for the answer.
    askToDelete({ id: "shelf-tidy", name: "Shelf Tidy" }, deletion, plugin.signal).catch(() => {});
    return () => plugin.abort();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- one question for each story
  }, []);
  return <PluginDeletionDialog />;
}

/**
 * The app's own question before a plugin deletes books or marks. It names the
 * plugin and everything that would go, whatever the plugin itself has shown.
 */
const meta = {
  title: "Interface/Plugins/PluginDeletionDialog",
  component: Asking,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof Asking>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OneBook: Story = { args: { kind: "books", count: 1, names: ["Walden"] } };

export const ManyBooks: Story = {
  args: {
    kind: "books",
    count: 40,
    names: Array.from({ length: 40 }, (_, n) => `The Collected Letters, Volume ${n + 1}`),
  },
};

export const Marks: Story = {
  args: {
    kind: "marks",
    count: 2,
    names: [
      "Simplify, simplify.",
      "I went to the woods because I wished to live deliberately, to front only the essential facts of life, and see if I could not learn what it had to teach, and not, when I came to die, discover that I had not lived.",
    ],
  },
};
