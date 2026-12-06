import type { Meta, StoryObj } from "@storybook/react-vite";
import { AppError, ERR_PLUGIN_UPDATE_REQUIRED } from "@read-aware/core";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { seed, withAtoms } from "../../../story-support/atoms";
import type { InstalledPlugin, PluginPermission } from "../../plugins/lib/plugin-types";
import { installedPluginsAtom } from "../../plugins/state/plugin-store";
import { PluginsPanel } from "./PluginsPanel";

function plugin(
  id: string,
  name: string,
  patch: Partial<InstalledPlugin> = {},
  permissions: PluginPermission[] = ["service:network"],
): InstalledPlugin {
  return {
    manifest: {
      id,
      name,
      version: "1.2.0",
      schemaVersion: 1,
      requires: {},
      author: "ReadAware",
      description: `${name} — a first-party plugin.`,
      permissions,
    },
    enabled: true,
    bookAccess: { mode: "all" },
    bookAccessSource: "user",
    ...patch,
  };
}

// Rows with book-reaching permissions get a settings gear for their book
// access (even when turned off); theme-only and network-only rows do not.
const installed: InstalledPlugin[] = [
  plugin("dictionary", "Dictionary", { builtin: true }, ["reading:read", "library:read", "service:llm", "agent:tools"]),
  plugin("editorial-themes", "Editorial Themes", { builtin: true }, ["ui:themes"]),
  plugin("rss-reader", "RSS Reader", { enabled: false }, ["service:network", "library:write", "reading:write"]),
  plugin("focus-timer", "Focus Timer"),
];

/**
 * Settings → Plugins: the Installed and Marketplace tabs, with the active
 * tab's primary action on the tab strip's trailing edge.
 *
 * Two things to know when reading these stories. Installing from a folder is a
 * desktop-only file dialog, so that action is inert here. And the tab strip
 * mounts both panels (the inactive one hidden), which means the Marketplace's
 * registry fetch fires on load exactly as it does in the app — its result is
 * whatever the network gives, so the marketplace's own states are covered
 * deterministically by `PluginMarketplaceView`'s stories instead.
 */
const meta = {
  title: "Interface/Settings/PluginsPanel",
  component: PluginsPanel,
  parameters: { layout: "fullscreen" },
  decorators: [withAtoms(seed(installedPluginsAtom, installed))],
} satisfies Meta<typeof PluginsPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A mixed shelf: bundled plugins, an installed one, and one turned off. */
export const Installed: Story = {};

/** Nothing installed beyond the bundle — or nothing at all. */
export const NoPlugins: Story = {
  decorators: [withAtoms(seed(installedPluginsAtom, []))],
};

/** A plugin that failed to activate reports its error on the row. */
export const WithFailedPlugin: Story = {
  decorators: [
    withAtoms(
      seed(installedPluginsAtom, [
        ...installed,
        plugin("broken", "Broken Plugin", {
          enabled: true,
          error: new Error("activate() threw: Cannot read properties of undefined"),
        }),
      ]),
    ),
  ],
};

/**
 * A plugin built for older host contracts says so. The update action needs
 * the marketplace (desktop only); see `PluginActivationError` for it.
 */
export const WithOutdatedPlugin: Story = {
  decorators: [
    withAtoms(
      seed(installedPluginsAtom, [
        ...installed,
        plugin("theme-schedule", "Theme Schedule", {
          enabled: true,
          error: new AppError(
            ERR_PLUGIN_UPDATE_REQUIRED,
            "requires services.storage ^1.0.0, but the host provides 2.6.0",
          ),
        }),
      ]),
    ),
  ],
};

/** Filtering the installed list. */
export const Searching: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getAllByRole("searchbox")[0], "reader");
  },
};

/** A query that matches nothing installed. */
export const NoMatches: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getAllByRole("searchbox")[0], "zzzz");
  },
};

/** A row's trash button asks for confirmation in a dialog before uninstalling. */
export const ConfirmingUninstall: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Uninstall Focus Timer" }));
    // The dialog portals to the body and fades in.
    const body = within(canvasElement.ownerDocument.body);
    const dialog = await body.findByRole("dialog", { name: "Uninstall Focus Timer?" });
    await waitFor(() => expect(dialog).toBeVisible());
  },
};
