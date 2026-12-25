import type { Meta, StoryObj } from "@storybook/react-vite";
import { PluginReportDialog } from "./PluginReportDialog";

/** Reporting a plugin to the marketplace's keepers, from its listing or its page. */
const meta = {
  title: "Interface/Plugins/PluginReportDialog",
  component: PluginReportDialog,
  parameters: { layout: "fullscreen" },
  args: {
    open: true,
    pluginName: "Dictionary",
    sending: false,
    failed: false,
    onClose: () => {},
    onSend: () => {},
  },
} satisfies Meta<typeof PluginReportDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};

export const Sending: Story = { args: { sending: true } };

/** The report did not go out: what was written stays, to send again. */
export const Failed: Story = { args: { failed: true } };
