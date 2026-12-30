import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { onSettingsPage } from "@/story-support/settings-page";
import { AIPanel } from "./AIPanel";

const meta = {
  title: "Interface/Settings/AIPanel",
  component: AIPanel,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof AIPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The section's overview before a model is connected: what is missing, how replies read, and the ways on. */
export const Default: Story = {};

/** The model's own page: the BYOK connection form. The connection test is the only live network call,
    and it's user-triggered; fields write through to this Storybook origin's localStorage. */
export const Model: Story = { decorators: [onSettingsPage("ai/model")] };

/** Web search on: an independent provider and key. */
export const WebSearch: Story = {
  decorators: [onSettingsPage("ai/webSearch")],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const enabled = canvas.getByRole("switch", { name: "Allow web search" });
    if (enabled.getAttribute("aria-checked") !== "true") await userEvent.click(enabled);
    const input = canvas.getByLabelText("Search API key", { selector: "input" });
    await userEvent.clear(input);
    await userEvent.type(input, "storybook-search-key");
  },
};

/** A separate model for quick work. */
export const SeparateFastModel: Story = {
  decorators: [onSettingsPage("ai/model")],
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("switch", { name: "Use a separate Fast model" }));
  },
};

/** An OpenAI-compatible endpoint: its address and format, and a model typed by name. */
export const CustomProvider: Story = {
  decorators: [onSettingsPage("ai/model")],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("combobox", { name: "AI Provider" }));
    await userEvent.click(
      within(canvasElement.ownerDocument.body).getByRole("option", {
        name: "Custom (OpenAI-compatible)",
      }),
    );
  },
};
