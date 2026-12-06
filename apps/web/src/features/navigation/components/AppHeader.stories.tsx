import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { useEffect } from "react";
import { ArrowsClockwise, Export, Trash } from "@phosphor-icons/react";
import { IconButton } from "@read-aware/ui";
import { PHONE_VIEWPORT_QUERY } from "@read-aware/ui/media";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { seed, withAtoms } from "../../../story-support/atoms";
import { CORE_MENU_DEFAULTS, menuConfigAtom, type MenuConfig } from "../../menus/state/menu-config";
import { headerActionsAtom } from "../../plugins/state/plugin-store";
import type { RegisteredHeaderAction } from "../../plugins/lib/plugin-types";
import type { HeaderActionEntry } from "../lib/header-actions";
import { AppHeader } from "./AppHeader";
import { shelfViewControl } from "./header.fixtures";

const pluginActions: RegisteredHeaderAction[] = [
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
];

/** The Agent page's conversation actions, shown ahead of the shelf items. */
const conversationActions: HeaderActionEntry[] = [
  {
    id: "new",
    inline: (
      <IconButton
        size="sm"
        label="New conversation"
        icon={<ArrowsClockwise size={16} weight="regular" aria-hidden="true" />}
      />
    ),
    overflow: { id: "new", label: "New conversation", run: () => {} },
  },
  {
    id: "export",
    inline: (
      <IconButton
        size="sm"
        label="Export conversation"
        icon={<Export size={16} weight="regular" aria-hidden="true" />}
      />
    ),
    overflow: { id: "export", label: "Export conversation", run: () => {} },
  },
  {
    id: "clear",
    inline: (
      <IconButton size="sm" label="Clear conversation" icon={<Trash size={16} weight="regular" aria-hidden="true" />} />
    ),
    overflow: { id: "clear", label: "Clear conversation", run: () => {} },
  },
];

/**
 * Stamps the shell attributes the desktop app sets on `<html>`.
 *
 * The window-chrome clearances are CSS, keyed off `data-tauri`/`data-os` — the
 * 8.25rem reserved for self-drawn caption controls, the macOS traffic-light
 * inset. Passing `chrome` alone would move the cluster but leave those insets
 * at 0, so the bar would render a arrangement that never actually ships.
 */
// The values are the app's own (environment.ts writes `mac`, not `macos`) —
// the CSS keys off these exact strings.
const withShellAttrs = (os: "mac" | "windows" | "linux"): Decorator =>
  function ShellAttrs(Story) {
    useEffect(() => {
      const html = document.documentElement;
      const prevOs = html.getAttribute("data-os");
      const prevTauri = html.getAttribute("data-tauri");
      html.setAttribute("data-os", os);
      html.setAttribute("data-tauri", "true");
      return () => {
        if (prevOs === null) html.removeAttribute("data-os");
        else html.setAttribute("data-os", prevOs);
        if (prevTauri === null) html.removeAttribute("data-tauri");
        else html.setAttribute("data-tauri", prevTauri);
      };
    }, []);
    return <Story />;
  };

/**
 * The app's single top bar on macOS: user-arranged primary destinations in the
 * centre, contextual and utility actions at the edges — never competing with
 * the navigation.
 *
 * The native traffic lights float over the top-LEFT, so the bar reserves an
 * inset there and keeps its own utility cluster on the right. The frameless
 * Windows/Linux arrangement is the mirror image of this and lives in its own
 * group, because almost nothing about the two layouts lines up.
 *
 * As the window narrows, utility actions collapse into the dots menu one at a
 * time, so the primary navigation is never the thing that gets squeezed —
 * resize the viewport on any story to see it.
 */
const meta = {
  title: "Interface/Navigation/AppHeader/macOS",
  component: AppHeader,
  parameters: { layout: "fullscreen" },
  args: {
    chrome: "mac",
    activeTopNav: "shelf",
    isImporting: false,
    onImport: () => {},
    onImportFolder: () => {},
    onOpenSettings: () => {},
    onOpenSearch: () => {},
    onTopNavChange: () => {},
  },
  decorators: [
    withShellAttrs("mac"),
    withAtoms(seed(headerActionsAtom, [])),
    (Story) => (
      <div className="min-h-64">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AppHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The shelf, the app's default destination. */
export const Shelf: Story = {};

/** The Agent page. */
export const Agent: Story = {
  args: { activeTopNav: "agent" },
};

/** A plugin page, which occupies the top-nav state like any other destination. */
export const PluginPage: Story = {
  args: { activeTopNav: "plugin:vocab:notebook" },
  decorators: [withAtoms(seed(headerActionsAtom, pluginActions))],
};

/** The stats page, which is a destination like any other. */
export const Stats: Story = {
  args: { activeTopNav: "stats" },
};

/** An import running: the action reports it rather than going quiet. */
export const Importing: Story = {
  args: { isImporting: true },
};

/** With a contextual control in the cluster — the shelf's view menu. */
export const WithViewControl: Story = {
  args: {
    viewControl: shelfViewControl,
  },
};

/** A quiet status beside the window controls — here, an available update. */
export const WithLeadingStatus: Story = {
  args: {
    leadingStatus: <span className="text-caption text-fg-muted">Update available</span>,
  },
};

/** The Agent page: its own actions first, then the user-arranged shelf items —
 *  as the window narrows the shelf items fold into the dots menu first. */
export const WithConversationActions: Story = {
  args: { activeTopNav: "agent", actions: conversationActions },
};

/** Plugin contributions in the header, alongside the core actions. */
export const WithPluginActions: Story = {
  decorators: [withAtoms(seed(headerActionsAtom, pluginActions))],
};

/** Everything at once — the bar's most crowded state. */
export const Crowded: Story = {
  args: {
    isImporting: true,
    leadingStatus: <span className="text-caption text-fg-muted">Update available</span>,
    viewControl: shelfViewControl,
  },
  decorators: [withAtoms(seed(headerActionsAtom, pluginActions))],
};

/** A phone-width viewport, where the cluster collapses to one overflow menu. */
export const PhoneWidth: Story = {
  globals: { viewport: { value: "mobile1", isRotated: false } },
  decorators: [
    (Story) => (
      <div className="w-[22rem] bg-[var(--ra-main-surface-color)]">
        <Story />
      </div>
    ),
  ],
};

/**
 * A phone with all four destinations in the navigation. Once the icons have
 * gone into the dots menu, the destinations that still do not fit fold into it
 * too, from the tail, instead of scrolling out of sight. The page you are on
 * always stays in the bar (see the Stats variant below).
 */
export const PhoneNavigationFolds: Story = {
  globals: PhoneWidth.globals,
  decorators: [
    // The narrowest phone (320px): four destinations no longer fit beside the dots.
    (Story) => (
      <div className="w-[20rem] bg-[var(--ra-main-surface-color)]">
        <Story />
      </div>
    ),
    withAtoms(
      seed(menuConfigAtom, {
        ...Object.fromEntries(
          Object.entries(CORE_MENU_DEFAULTS).map(([surface, visible]) => [surface, { visible, overflow: [] }]),
        ),
        primaryNav: {
          visible: ["core:library", "core:agent", "core:annotations", "core:stats"],
          overflow: [],
        },
      } as MenuConfig),
    ),
  ],
  play: async ({ canvasElement }) => {
    const view = canvasElement.ownerDocument.defaultView;
    await expect(view?.matchMedia(PHONE_VIEWPORT_QUERY).matches, "rendered at phone width").toBe(true);
    const canvas = within(canvasElement);
    const nav = canvas.getByRole("navigation", { name: "Primary navigation" });
    await expect(within(nav).queryByRole("button", { name: "Reading stats" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "More" }));
    const folded = await canvas.findByRole("button", { name: "Reading stats" });
    await waitFor(() => expect(folded).toBeVisible());
  },
};

/** The same phone on the Reading stats page: the current page takes a slot. */
export const PhoneNavigationFoldsOnStats: Story = {
  ...PhoneNavigationFolds,
  args: { activeTopNav: "stats" },
  play: async ({ canvasElement }) => {
    const nav = within(canvasElement).getByRole("navigation", { name: "Primary navigation" });
    await expect(within(nav).getByRole("button", { name: "Reading stats" })).toHaveAttribute("aria-current", "page");
    // It took the slot of the destination before it, which went into the dots menu.
    await expect(within(nav).queryByRole("button", { name: "Notes" })).toBeNull();
  },
};
