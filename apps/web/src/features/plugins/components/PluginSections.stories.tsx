import type { Meta, StoryObj } from "@storybook/react-vite";
import { AppError } from "@read-aware/core";
import { seed, withAtoms } from "@/story-support/atoms";
import type { PluginView, RegisteredSection } from "../lib/plugin-types";
import { sectionsAtom } from "../state/contributions";
import { pluginsReadyAtom } from "../state/installed-plugins";
import { PluginSections } from "./PluginSections";

const PLACES: RegisteredSection["places"] = ["shelf", "book", "book-end", "agent", "stats"];

const section = (id: string, title: string, view: RegisteredSection["view"]): RegisteredSection => ({
  id,
  title,
  places: PLACES,
  key: `stories:${id}`,
  pluginId: "stories",
  pluginName: "Stories",
  view,
});

const goal: PluginView = {
  kind: "blocks",
  blocks: [
    {
      kind: "group",
      gap: "tight",
      blocks: [
        { kind: "progress", value: 12, max: 30, label: "12 of 30 min" },
        { kind: "text", variant: "caption", tone: "subtle", text: "18 min to go · 2 days in a row" },
      ],
    },
  ],
};
const passage: PluginView = {
  kind: "detail",
  content: [
    { kind: "text", text: "“It is a truth universally acknowledged…”" },
    { kind: "text", variant: "caption", tone: "subtle", text: "Pride and Prejudice, marked a year ago" },
  ],
  actions: [{ id: "another", label: "Another", run: () => undefined }],
};

const offered = (...sections: RegisteredSection[]) =>
  withAtoms(seed(pluginsReadyAtom, true), seed(sectionsAtom, sections));

/** Blocks of plugins on the app's own pages: side by side on the wide ones, under each other elsewhere. */
const meta = {
  title: "Interface/Plugins/PluginSections",
  component: PluginSections,
  parameters: { layout: "padded" },
  args: { place: "shelf" },
} satisfies Meta<typeof PluginSections>;
export default meta;
type Story = StoryObj<typeof meta>;

export const OnTheShelf: Story = {
  decorators: [
    offered(
      section("goal", "Today’s goal", () => goal),
      section("passage", "From your marks", () => passage),
    ),
  ],
};

export const OnABook: Story = {
  args: { place: "book", book: { id: "emma", title: "Emma" } },
  decorators: [
    (Story) => (
      <div className="max-w-md">
        <Story />
      </div>
    ),
    offered(
      section("goal", "Today’s goal", () => goal),
      section("passage", "From your marks", () => passage),
    ),
  ],
};

export const CouldNotBeShown: Story = {
  decorators: [
    offered(
      section("goal", "Today’s goal", () => {
        throw new AppError("network/offline", "offline", { retryable: true });
      }),
    ),
  ],
};
