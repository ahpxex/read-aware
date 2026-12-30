import type { Meta, StoryObj } from "@storybook/react-vite";
import { Stack } from "@read-aware/ui";
import { userEvent, within } from "storybook/test";
import { useAISetup } from "../hooks/useAISetup";
import { AIAdvancedGroup, AIConnectionGroup } from "./AIConfigPanel";

function ModelPage() {
  const setup = useAISetup();
  return (
    <Stack className="gap-6.5">
      <AIConnectionGroup setup={setup} />
      <AIAdvancedGroup setup={setup} />
    </Stack>
  );
}

/**
 * The BYOK connection form: provider, key, model, and the advanced block.
 *
 * It renders against this Storybook origin's own stored settings, so it starts
 * unconfigured and the fields write through as you type. The "Test" button is
 * the only live network call in the whole component, and it is user-triggered.
 * Subscription state comes from the relay, which Storybook cannot reach — the
 * account rows therefore show the signed-out shape.
 */
const meta = {
  title: "Interface/Settings/AIConfigPanel",
  component: ModelPage,
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ModelPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Unconfigured: pick a provider, paste a key, choose a model. */
export const Default: Story = {};

/** A custom OpenAI-compatible endpoint, which reveals the base-URL fields. */
export const CustomProvider: Story = {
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
