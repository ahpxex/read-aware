import type { Meta, StoryObj } from "@storybook/react-vite";
import { Skeleton } from "@read-aware/ui";
import { seed, withAtoms } from "@/story-support/atoms";
import type { PluginBlock, PluginView, RegisteredBlock } from "../lib/plugin-types";
import { blocksAtom } from "../state/contributions";
import { pluginsReadyAtom } from "../state/installed-plugins";
import { PluginBeside, PluginBesideButtons } from "./PluginBeside";

const block = (id: string, title: string, view: RegisteredBlock["view"]): RegisteredBlock => ({
  id,
  title,
  icon: "funnel",
  places: ["shelf.wall:start"],
  key: `stories:${id}`,
  pluginId: "stories",
  pluginName: "Stories",
  view,
});

const choice = (title: string, items: [name: string, count: number, current?: boolean][]): PluginBlock => ({
  kind: "section",
  title,
  gap: "tight",
  blocks: [
    {
      kind: "list",
      items: items.map(([name, count, current = false]) => ({
        id: name,
        title: name,
        current,
        accessories: [{ kind: "text", text: String(count) }],
        onSelect: () => undefined,
      })),
    },
  ],
});

/** Groups with names of their own: the column does not put its own over them. */
const filters: PluginView = {
  kind: "blocks",
  blocks: [
    choice("Status", [
      ["Reading", 3],
      ["Not started", 41, true],
      ["Finished", 18],
    ]),
    choice("Authors", [
      ["Jane Austen", 6],
      ["Henry David Thoreau", 2],
      ["A name that is much too long for a column beside the books", 1],
    ]),
  ],
};
const note: PluginView = { kind: "markdown", markdown: "A book you marked a year ago: **Walden**." };

/** What plugins put beside the books: a column in a window, and on a phone a button that opens it on a sheet. */
const meta = {
  title: "Interface/Plugins/PluginBeside",
  component: PluginBeside,
  parameters: { layout: "padded" },
  args: { place: "shelf.wall:start" },
  decorators: [
    (Story) => (
      <div className="flex items-start gap-10">
        <Story />
        <div className="grid flex-1 grid-cols-3 gap-6">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <Skeleton key={n} className="aspect-[2/3]" />
          ))}
        </div>
      </div>
    ),
    withAtoms(
      seed(pluginsReadyAtom, true),
      seed(blocksAtom, [block("filters", "Filters", () => filters), block("today", "From a year ago", () => note)]),
    ),
  ],
} satisfies Meta<typeof PluginBeside>;
export default meta;
type Story = StoryObj<typeof meta>;

export const InAWindow: Story = {};

export const OnAPhone: Story = {
  render: () => <PluginBesideButtons places={["shelf.wall:start", "shelf.wall:end"]} />,
};
