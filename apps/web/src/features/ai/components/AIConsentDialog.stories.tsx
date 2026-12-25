import type { Meta, StoryObj } from "@storybook/react-vite";
import { aiRecipient } from "../lib/ai-consent";
import { AIConsentDialogView } from "./AIConsentDialog";

/**
 * Asked on iPhone and iPad before the first request to an AI service: who gets
 * the reader's text, what goes with it, and which way it goes.
 */
const meta = {
  title: "Interface/AI/AIConsentDialog",
  component: AIConsentDialogView,
  parameters: { layout: "fullscreen" },
  args: { open: true, recipient: aiRecipient({ provider: "anthropic" }), onAnswer: () => {} },
} satisfies Meta<typeof AIConsentDialogView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The reader's own key: straight from the device to the service. */
export const OwnKey: Story = {};

/** Built-in AI: through ReadAware's server to the company that runs the model. */
export const BuiltIn: Story = { args: { recipient: aiRecipient({ provider: "readaware" }) } };

/** The reader's own server, by its address. */
export const CustomEndpoint: Story = {
  args: { recipient: aiRecipient({ provider: "custom", customBaseUrl: "https://llm.example.com/v1" }) },
};
