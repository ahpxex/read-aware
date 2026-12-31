import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { HIGHLIGHT_COLORS } from "@/features/annotations";
import type { RegisteredSelectionAction } from "@/features/plugins/lib/plugin-types";
import { selectionActionsAtom } from "@/features/plugins/state/contributions";
import type { SelectionOverlayRect } from "@/features/selection";
import { seed, withAtoms } from "@/story-support/atoms";
import { ReaderAnnotationMenu } from "./ReaderAnnotationMenu";

// Anchor coordinates are container-space: useAnchoredMenuPosition measures the
// component's own inset-0 overlay, so the decorator frame must be `relative`
// and tall enough that the menu fits above the anchor.
const anchorRect: SelectionOverlayRect = { left: 200, top: 200, width: 220, height: 22 };

function action(id: string, title: string, icon: string, role?: "lookup"): RegisteredSelectionAction {
  return {
    id,
    title,
    icon,
    role,
    key: `demo:${id}`,
    pluginId: "demo",
    pluginName: "Demo plugin",
    run: () => undefined,
  };
}

const pluginActions = withAtoms(
  seed(selectionActionsAtom, [
    action("lookup", "Look up", "magnifying-glass", "lookup"),
    action("translate", "Translate", "translate"),
    action("save", "Save to notebook", "notebook"),
  ]),
);

const pluginInput = {
  text: "waxwing",
  context: "I was the shadow of the waxwing slain",
  cfiRange: "epubcfi(/6/14!/4/2/2,/1:0,/1:34)",
  chapterHref: "chapter-1.xhtml",
  book: { id: "book-1", title: "Pale Fire", author: "Vladimir Nabokov" },
  source: "annotation" as const,
};

const meta = {
  title: "Interface/Reader/ReaderAnnotationMenu",
  component: ReaderAnnotationMenu,
  parameters: { layout: "fullscreen" },
  args: {
    anchorRect,
    activeColor: "yellow",
    onRecolor: () => {},
    onCopy: () => {},
    onAddNote: () => {},
    onAskAI: () => {},
    onRemove: () => {},
  },
  decorators: [
    (Story) => (
      <div className="relative h-[28rem] overflow-hidden rounded-surface border border-border">
        {/* Faux tapped highlight at the anchor, so the menu's placement reads. */}
        <div
          aria-hidden="true"
          className="absolute"
          style={{
            backgroundColor: HIGHLIGHT_COLORS.yellow,
            opacity: "var(--overlayer-highlight-opacity)",
            left: anchorRect.left,
            top: anchorRect.top,
            width: anchorRect.width,
            height: anchorRect.height,
          }}
        />
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ReaderAnnotationMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A tapped yellow mark: recolor swatches, note, copy, ask-AI, plugin actions, remove. */
export const YellowHighlight: Story = {};

/** The ring follows the mark's current colour — here the pink swatch is active. */
export const PinkHighlight: Story = {
  args: { activeColor: "pink" },
};

/** Plugins' actions: a lookup in the bar behind a divider, the others behind "more". */
export const WithPluginActions: Story = {
  args: { pluginInput },
  decorators: [pluginActions],
};

/** Where the actions do not fit they go behind "more"; the bar stays one row, with the colors and Remove in it. */
export const InANarrowPane: Story = {
  args: { pluginInput, anchorRect: { left: 40, top: 200, width: 120, height: 22 } },
  decorators: [
    pluginActions,
    (Story) => (
      <div className="absolute inset-y-0 left-0" style={{ width: 260 }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const bar = within(await within(canvasElement).findByRole("toolbar", { name: "Actions for the mark" }));
    await expect(bar.queryByRole("button", { name: "Look up" })).toBeNull();
    await expect(bar.getByRole("button", { name: "More" })).toBeVisible();
    const middles = bar.getAllByRole("button").map((button) => {
      const { top, height } = button.getBoundingClientRect();
      return Math.round(top + height / 2);
    });
    await expect(new Set(middles).size).toBe(1);
  },
};
