import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import type { PluginBlockPlace, RegisteredBlock } from "@/features/plugins/lib/plugin-types";
import { blocksAtom } from "@/features/plugins/state/contributions";
import { pluginsReadyAtom } from "@/features/plugins/state/installed-plugins";
import { seed, withAtoms } from "@/story-support/atoms";
import { ShelfViewMenu } from "./ShelfViewMenu";

const block = (id: string, title: string, places: PluginBlockPlace[]): RegisteredBlock => ({
  id,
  title,
  places,
  key: `stories:${id}`,
  pluginId: "stories",
  pluginName: "Stories",
  view: () => null,
});

const meta = {
  title: "Interface/Shelf/ShelfViewMenu",
  component: ShelfViewMenu,
  parameters: { layout: "centered" },
  decorators: [
    (Story) => (
      <div className="flex h-80 w-[28rem] items-start justify-end p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ShelfViewMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Click the slider icon to open the view menu (layout / grouping / sorting).
 *  State is persisted to localStorage, so it is shared with the live shelf. */
export const Default: Story = {};

/** The open menu: layout, grouping and sorting. */
export const Open: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: /shelf view/i }));
  },
};

/** With plugins: a layout of theirs beside ours, and what stands around the books. */
export const WithPlugins: Story = {
  ...Open,
  decorators: [
    withAtoms(
      seed(pluginsReadyAtom, true),
      seed(blocksAtom, [
        block("timeline", "Timeline", ["shelf.wall:instead"]),
        block("filters", "Filters", ["shelf.wall:start", "shelf.wall:end"]),
      ]),
    ),
  ],
};
