import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import type { PluginHeaderSurface, RegisteredHeaderAction } from "../lib/plugin-types";
import { PluginHeaderItem } from "./PluginHeaderItem";
import { expectScrollsToEdge, findScroller } from "@/story-support/surface-edge";
import { everyBlockKind } from "./plugin.fixtures";

function headerAction(
  id: string,
  title: string,
  icon: string,
  surface: PluginHeaderSurface,
  presentation: "popup" | "page" = "popup",
): RegisteredHeaderAction {
  return {
    id,
    title,
    icon,
    surface,
    presentation,
    key: `demo:${id}`,
    pluginId: "demo",
    pluginName: "Demo plugin",
    view: () => ({
      kind: "detail",
      title,
      content: everyBlockKind.slice(0, 5),
    }),
  };
}

const shelfActions = [
  headerAction("notebook", "Vocabulary notebook", "notebook", "shelf", "page"),
  headerAction("feeds", "Feeds", "rows", "shelf", "page"),
  headerAction("quick", "Quick lookup", "magnifying-glass", "shelf"),
  headerAction("stats", "Plugin stats", "chart-line-up", "shelf"),
];

const readerActions = [
  headerAction("lookup", "Look up", "magnifying-glass", "reader"),
  headerAction("speak", "Read aloud", "speaker", "reader"),
  headerAction("outline", "Outline", "list-bullets", "reader"),
];

/**
 * A plugin's button in a header bar: a page action navigates, a popup action
 * opens an anchored Popover whose view loads on open.
 */
const meta = {
  title: "Interface/Plugins/PluginHeaderItem",
  component: PluginHeaderItem,
  parameters: { layout: "centered" },
  args: { action: shelfActions[0]!, onOpenPage: () => {} },
  decorators: [
    (Story) => (
      <div className="flex w-[28rem] items-center justify-end gap-1 rounded-surface border border-border bg-surface px-3 py-2">
        <span className="mr-auto text-sm text-fg-subtle">Header</span>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PluginHeaderItem>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A single item on its own — how the menu-config surfaces render these. */
export const SingleItemPageAction: Story = {
  args: { action: shelfActions[0]!, onOpenPage: () => {} },
};

/**
 * Views 1.13 `size: "wide"`: the popup opens wider than its standard width
 * for a table, capped by the window edge.
 */
export const WidePopupAction: Story = {
  args: {
    action: {
      ...readerActions[2]!,
      view: () => ({
        kind: "table",
        size: "wide",
        columns: [
          { id: "chapter", label: "Chapter" },
          { id: "words", label: "Words", align: "end" },
          { id: "minutes", label: "Minutes", align: "end" },
          { id: "notes", label: "Notes", align: "end" },
        ],
        rows: Array.from({ length: 6 }, (_, i) => ({
          id: `c${i}`,
          label: `Chapter ${i + 1}`,
          cells: { chapter: `Chapter ${i + 1}`, words: 4200 + i * 310, minutes: 18 + i, notes: i },
        })),
      }),
    },
  },
};

/**
 * The popup variant of a single item, which loads its view when opened; the
 * view scrolls to the popover's edge.
 */
export const SingleItemPopupAction: Story = {
  args: { action: readerActions[0] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Look up" }));
    const popover = await canvas.findByRole("dialog");
    await expectScrollsToEdge(popover, await findScroller(popover));
  },
};
