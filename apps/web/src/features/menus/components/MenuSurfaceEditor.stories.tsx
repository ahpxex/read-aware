import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { seed, withAtoms } from "@/story-support/atoms";
import { STORY_QUESTIONS, withSavedQuestions } from "@/story-support/saved-questions";
import type { RegisteredHeaderAction, RegisteredSelectionAction } from "@/features/plugins/lib/plugin-types";
import { headerActionsAtom, selectionActionsAtom } from "@/features/plugins/state/contributions";
import {
  CORE_MENU_DEFAULTS,
  CORE_OVERFLOW_DEFAULTS,
  defaultMenuConfig,
  menuConfigAtom,
  pluginMenuId,
} from "../state/menu-config";
import type { MenuConfig, MenuSurface, SurfaceLayout } from "../state/menu-config";
import { MenuSurfaceEditor } from "./MenuSurfaceEditor";

const headerActions: RegisteredHeaderAction[] = [
  {
    id: "notebook",
    title: "Vocabulary notebook",
    icon: "notebook",
    surface: "shelf",
    presentation: "page",
    key: "vocab:notebook",
    pluginId: "vocab",
    pluginName: "Vocabulary",
    view: () => ({ kind: "detail", content: [] }),
  },
  {
    id: "feeds",
    title: "Feeds",
    icon: "rows",
    surface: "shelf",
    presentation: "popup",
    key: "rss:feeds",
    pluginId: "rss",
    pluginName: "RSS Reader",
    view: () => ({ kind: "detail", content: [] }),
  },
  {
    id: "aloud",
    title: "Read aloud",
    icon: "speaker",
    surface: "reader",
    presentation: "popup",
    key: "tts:aloud",
    pluginId: "tts",
    pluginName: "Text to speech",
    view: () => ({ kind: "detail", content: [] }),
  },
];

const selectionActions: RegisteredSelectionAction[] = [
  {
    id: "lookup",
    title: "Look up",
    icon: "magnifying-glass",
    role: "lookup",
    key: "dictionary:lookup",
    pluginId: "dictionary",
    pluginName: "Dictionary",
    run: () => undefined,
  },
  {
    id: "translate",
    title: "Translate",
    icon: "translate",
    key: "dictionary:translate",
    pluginId: "dictionary",
    pluginName: "Dictionary",
    run: () => undefined,
  },
];

/** A config built from the app's own defaults, patched per story. */
function config(patch: Partial<Record<MenuSurface, SurfaceLayout>> = {}): MenuConfig {
  return { ...defaultMenuConfig(), ...patch };
}

/** Seeds the layout plus the plugin contributions that appear as draggables. */
function layout(patch: Partial<Record<MenuSurface, SurfaceLayout>> = {}) {
  return withAtoms(
    seed(menuConfigAtom, config(patch)),
    seed(headerActionsAtom, headerActions),
    seed(selectionActionsAtom, selectionActions),
  );
}

/**
 * The drag-to-arrange editor for one surface: what stands in the bar on one
 * plate, what waits in the More menu on another, chips dragging between the
 * two. Each chip is also a button whose menu moves it — the keyboard,
 * screen reader and touch path.
 *
 * Both the layout and the plugin contributions live in atoms, so the stories
 * seed them — otherwise the editor would show whatever this Storybook origin's
 * localStorage happens to hold, and no plugin rows at all.
 */
const meta = {
  title: "Interface/Menus/MenuSurfaceEditor",
  component: MenuSurfaceEditor,
  parameters: { layout: "padded" },
  args: { surface: "shelfHeader" },
  decorators: [
    layout(),
    (Story) => (
      <div className="mx-auto max-w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof MenuSurfaceEditor>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The shelf header on defaults, with two plugin pages available to place. */
export const ShelfHeader: Story = {};

/** The primary navigation: its pages by name alone, and the pages it does not hold below, to add. */
export const PrimaryNav: Story = {
  args: { surface: "primaryNav" },
};

/** The reader header, whose plugin contributions are a different set. */
export const ReaderHeader: Story = {
  args: { surface: "readerHeader" },
};

/** The phone reader's bottom toolbar: contents and notes are arrangeable too. */
export const ReaderToolbar: Story = {
  args: { surface: "readerToolbar" },
};

/** The selection menu, the densest surface. */
export const Selection: Story = {
  args: { surface: "selection" },
};

/** A chat's message field: the image and the saved questions, beside the field or behind its "+". */
export const Composer: Story = {
  args: { surface: "agentComposer" },
  beforeEach: withSavedQuestions(STORY_QUESTIONS),
};

/** Everything demoted: the bar is bare and the overflow carries the surface. */
export const AllOverflowed: Story = {
  decorators: [
    layout({
      shelfHeader: {
        visible: [],
        overflow: [...CORE_MENU_DEFAULTS.shelfHeader, ...CORE_OVERFLOW_DEFAULTS.shelfHeader],
      },
    }),
  ],
};

/** Plugin items promoted into the bar, beside the core ones. */
export const WithPluginItemsPinned: Story = {
  decorators: [
    layout({
      shelfHeader: {
        visible: [...CORE_MENU_DEFAULTS.shelfHeader, pluginMenuId("vocab:notebook"), pluginMenuId("rss:feeds")],
        overflow: [...CORE_OVERFLOW_DEFAULTS.shelfHeader],
      },
    }),
  ],
};

/**
 * The primary nav at its cap (four visible), so no page can be added. It also has a floor of one — it
 * is the only way between Library and Agent — so the last item cannot be
 * dragged out.
 */
export const PrimaryNavAtCap: Story = {
  args: { surface: "primaryNav" },
  decorators: [
    layout({
      primaryNav: {
        visible: ["core:library", "core:agent", "core:stats", pluginMenuId("vocab:notebook")],
        overflow: [],
      },
    }),
  ],
};

/** No plugins installed: only the core items are arrangeable. */
export const WithoutPlugins: Story = {
  decorators: [withAtoms(seed(menuConfigAtom, config()), seed(headerActionsAtom, []), seed(selectionActionsAtom, []))],
};

/**
 * The keyboard path: Search, focused and opened with Enter, takes its first
 * move (one place right). Focus stays on it and its new place is announced.
 */
export const KeyboardMove: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    (await canvas.findByRole("button", { name: "Search" })).focus();
    await userEvent.keyboard("{Enter}");
    await expect(canvas.getByRole("menuitem", { name: "Move right" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(canvas.getByRole("button", { name: "Search" })).toHaveFocus());
    await expect(canvas.getByText("Search moved to Shelf header, position 2 of 5.")).toBeInTheDocument();
  },
};

/**
 * A page's moves, open: along the More menu, back to the bar, or into the
 * primary navigation — the other surface that offers pages.
 */
export const PageMovesOpen: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: "Vocabulary notebook" }));
    const moves = canvas.getAllByRole("menuitem").map((entry) => entry.textContent);
    await expect(moves).toEqual(["Move left", "Move right", "Move to Shelf header", "Move to Primary navigation"]);
  },
};
