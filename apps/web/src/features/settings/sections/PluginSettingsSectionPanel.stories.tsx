import type { Meta, StoryObj } from "@storybook/react-vite";
import { AppError, ERR_PLUGIN_UPDATE_REQUIRED } from "@read-aware/core";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { installStoryPluginSecrets } from "@/story-support/plugin-secrets";
import type { InstalledPlugin, PluginManifest } from "@/features/plugins/lib/plugin-types";
import { PluginSettingsSectionPanel } from "./PluginSettingsSectionPanel";

const manifest: PluginManifest = {
  id: "story-dictionary",
  name: "Dictionary",
  version: "1.4.0",
  schemaVersion: 1,
  requires: {},
  author: "ReadAware",
  description: "Look up words while reading and keep a vocabulary notebook.",
  permissions: ["annotations:write", "service:network"],
  settings: [
    {
      kind: "toggle",
      id: "autoSave",
      label: "Save every lookup",
      description: "Adds each word you look up to the notebook.",
      value: true,
    },
    { kind: "number", id: "perPage", label: "Entries per page", value: 25, min: 5, max: 100, step: 5 },
    {
      kind: "select",
      id: "source",
      label: "Definition source",
      value: "wiktionary",
      options: [
        { value: "wiktionary", label: "Wiktionary" },
        { value: "model", label: "Ask the model" },
      ],
    },
    {
      kind: "text",
      id: "endpoint",
      label: "Custom endpoint",
      placeholder: "https://…",
      helperText: "Leave empty to use the built-in source.",
      visibleWhen: { field: "source", equals: "wiktionary" },
    },
    { kind: "secret", id: "api_key", label: "API key", helperText: "Stored encrypted; never shown again." },
  ],
};

const plugin: InstalledPlugin = { manifest, enabled: true, bookAccess: { mode: "all" }, bookAccessSource: "user" };

/**
 * One installed plugin's page, opened from its row on Plugins: what it is and
 * may do, its declared settings while it is enabled, the host's book access
 * for it when the plugin can reach books on its own, and uninstalling it.
 *
 * The values live in the plugin's own storage, so these stories read and write
 * this Storybook origin's copy: editing a field here persists exactly as it
 * would in the app. The section rebuilds itself whenever that storage changes,
 * so an agent write or another surface reaches an open form instead of being
 * shadowed by a mount-time snapshot.
 */
const meta = {
  title: "Interface/Settings/PluginSettingsSectionPanel",
  component: PluginSettingsSectionPanel,
  parameters: { layout: "fullscreen" },
  args: { plugin },
} satisfies Meta<typeof PluginSettingsSectionPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * A plugin with a full settings form, including a conditional field. Plugin
 * secrets are an in-memory store in Storybook (`story-support/plugin-secrets`),
 * so the key field starts unset and saving one works as in the app.
 */
export const Default: Story = {};

/** A key already saved: the field says so without echoing it, and offers Clear. */
export const SavedApiKey: Story = {
  beforeEach: () => installStoryPluginSecrets({ "story-dictionary": { api_key: "sk-story" } }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByPlaceholderText("Saved — enter a new value to replace")).toBeVisible());
    await expect(canvas.getByRole("button", { name: "Clear" })).toBeVisible();
  },
};

/** Saving a key: Enter stores it, the draft clears and the field shows it saved. */
export const SavingApiKey: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const field = canvas.getByLabelText("API key", { selector: "input" });
    await userEvent.type(field, "sk-new{Enter}");
    await waitFor(() => expect(canvas.getByPlaceholderText("Saved — enter a new value to replace")).toBeVisible());
    await expect(field).toHaveValue("");
  },
};

/** A single setting — the panel frame still carries the name and description. */
export const SingleSetting: Story = {
  args: {
    plugin: {
      ...plugin,
      manifest: {
        ...manifest,
        id: "story-focus-timer",
        name: "Focus Timer",
        description: "A quiet pomodoro timer for reading sessions.",
        permissions: [],
        settings: [{ kind: "number", id: "minutes", label: "Session length", value: 25 }],
      },
    },
  },
};

/** No description declared: the header collapses to the plugin's name. */
export const WithoutDescription: Story = {
  args: {
    plugin: { ...plugin, manifest: { ...manifest, id: "story-bare", description: undefined } },
  },
};

/**
 * A plugin that declares no settings of its own: the page exists for its book
 * access alone, and is shown even while the plugin is turned off.
 */
export const BookAccessOnly: Story = {
  args: {
    plugin: {
      ...plugin,
      enabled: false,
      bookAccess: { mode: "current" },
      manifest: { ...manifest, id: "story-annotations", name: "Annotations", settings: [] },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: "Current book" })).toHaveAttribute("aria-pressed", "true");
    await expect(canvas.queryByRole("button", { name: "Save access" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "All books" }));
    await expect(canvas.getByRole("button", { name: "Save access" })).toBeEnabled();
  },
};

/** A legacy install: its book access was derived from old domain consent, and the page says so. */
export const LegacyBookAccess: Story = {
  args: { plugin: { ...plugin, bookAccess: undefined, bookAccessSource: undefined } },
};

/** Uninstalling sits at the bottom of the page and asks in a dialog first. */
export const ConfirmingUninstall: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Uninstall" }));
    // The dialog portals to the body and fades in.
    const body = within(canvasElement.ownerDocument.body);
    const dialog = await body.findByRole("dialog", { name: "Uninstall Dictionary?" });
    await waitFor(() => expect(dialog).toBeVisible());
  },
};

/** A built-in plugin cannot be uninstalled, so its page has no uninstall group. */
export const BuiltIn: Story = {
  args: { plugin: { ...plugin, builtin: true } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole("button", { name: "Uninstall" })).toBeNull();
  },
};

/** A plugin that cannot run says why at the top of its page; its row only says it is not running. */
export const NotRunning: Story = {
  args: {
    plugin: {
      ...plugin,
      error: new AppError(ERR_PLUGIN_UPDATE_REQUIRED, "requires services.storage ^1.0.0, but the host provides 2.6.0"),
    },
  },
};

/** Turned off: the declared form waits for the plugin, while book access stays editable. */
export const TurnedOff: Story = {
  args: { plugin: { ...plugin, enabled: false } },
};

const AI_CONFIG_KEY = "read-aware-ai-config";
const modelChoicePlugin: InstalledPlugin = {
  ...plugin,
  manifest: {
    ...manifest,
    id: "story-model-dictionary",
    permissions: ["service:llm"],
    requires: { services: { llm: "^1.8.0" } },
    settings: [],
    modelChoices: [{ id: "lookup", role: "fast", label: "Dictionary model" }],
  },
};
const storedPick = () =>
  JSON.parse(localStorage.getItem(AI_CONFIG_KEY) ?? "{}")?.models?.custom?.pluginModels?.["story-model-dictionary"]
    ?.lookup;

/**
 * A plugin that declares a model choice (llm 1.8). It follows the app's Fast
 * model until the user turns on a separate one; the pick is kept per AI provider
 * in the connection settings, here this Storybook origin's copy. A custom
 * endpoint takes a typed model id, saved when the field loses focus.
 */
export const ModelChoice: Story = {
  args: { plugin: modelChoicePlugin },
  beforeEach: () => {
    localStorage.setItem(
      AI_CONFIG_KEY,
      JSON.stringify({
        provider: "custom",
        models: { custom: { model: "story-main", customBaseUrl: "https://example.invalid/v1" } },
      }),
    );
    return () => localStorage.removeItem(AI_CONFIG_KEY);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("heading", { name: "Dictionary model" })).toBeVisible();
    await expect(canvas.getByText("Uses the app’s Fast model: story-main")).toBeVisible();
    await userEvent.click(canvas.getByRole("switch", { name: "Use a separate model" }));
    const field = await canvas.findByLabelText("Model");
    await expect(field).toHaveValue("story-main");
    await userEvent.clear(field);
    await userEvent.type(field, "story-quick");
    await userEvent.tab();
    await waitFor(() => expect(storedPick()).toBe("story-quick"));
    await userEvent.click(canvas.getByRole("switch", { name: "Use a separate model" }));
    await waitFor(() => expect(storedPick()).toBeUndefined());
    await expect(canvas.getByText("Uses the app’s Fast model: story-main")).toBeVisible();
  },
};

/** Before AI is set up there is no provider to pick for, so the group points to AI settings. */
export const ModelChoiceWithoutAI: Story = {
  args: { plugin: modelChoicePlugin },
  beforeEach: () => localStorage.removeItem(AI_CONFIG_KEY),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("Set up AI to choose the model this plugin uses.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Open AI settings" })).toBeVisible();
  },
};
