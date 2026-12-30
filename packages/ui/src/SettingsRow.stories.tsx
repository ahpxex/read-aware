import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./Button";
import { Plate } from "./Plate";
import { Progress } from "./Progress";
import { SettingsRow } from "./SettingsRow";
import { Toggle } from "./Toggle";

const meta = {
  title: "Design System/Components/SettingsRow",
  component: SettingsRow,
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SettingsRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The canonical row: title + helper description with a trailing toggle. */
export const Default: Story = {
  args: {
    title: "Keep running in the background",
    description: "Closing the window keeps ReadAware in the menu bar, so reminders still ring.",
    control: <Toggle aria-label="Keep running in the background" checked onChange={() => {}} />,
  },
};

/** Title only — the description line is omitted, the control stays trailing. */
export const WithoutDescription: Story = {
  args: {
    title: "Check spelling while typing",
    control: <Toggle aria-label="Check spelling while typing" checked={false} onChange={() => {}} />,
  },
};

/** What a setting is, behind a mark after its title, for a reader who asks. */
export const WithHint: Story = {
  args: {
    title: "Send highlighted text",
    hint: "The passage you selected goes to your AI provider with your question. Without it, the answer rests on your question alone.",
    control: <Toggle aria-label="Send highlighted text" checked onChange={() => {}} />,
  },
};

/** A button control instead of a toggle, for one-shot actions. */
export const WithButtonControl: Story = {
  args: {
    title: "Check for updates",
    description: "You’re on version 0.2.6.",
    control: (
      <Button variant="outline" size="sm" onClick={() => {}}>
        Check now
      </Button>
    ),
  },
};

/** Block content under the row, across its full width — here a usage meter. */
export const WithDetail: Story = {
  args: {
    title: "Book files",
    description: "412 MB of 1 GB",
    detail: <Progress value={412} max={1024} size="sm" label="Book files" />,
  },
};

/** A stack of rows with mixed controls, told apart by the room each has:
    the rhythm of a settings plate. */
export const RowList: Story = {
  args: { title: "Launch at startup" },
  render: () => (
    <Plate>
      <SettingsRow
        title="Launch at startup"
        control={<Toggle aria-label="Launch at startup" checked onChange={() => {}} />}
      />
      <SettingsRow
        title="Open book files with ReadAware"
        hint="EPUB, MOBI, AZW3, PDF, FB2, CBZ and TXT files open in ReadAware from a double-click."
        control={<Toggle aria-label="Open book files with ReadAware" checked={false} onChange={() => {}} />}
      />
      <SettingsRow
        title="Stored memory"
        description="What the assistant has learned about your reading."
        control={
          <Button variant="outline" size="sm" disabled>
            Clear memory
          </Button>
        }
      />
    </Plate>
  ),
};

/** The row is the way to a page of its own: all of it is one button, with the setting's value in words. */
export const OpensPage: Story = {
  args: {
    title: "Web search",
    hint: "Your AI companion may look things up.",
    control: "Tavily",
    opens: { onClick: () => {} },
  },
};

/** A page behind the row and a switch over it: two controls, each with its own name. */
export const OpensPageWithSwitch: Story = {
  args: {
    title: "Dictionary",
    description: "Look up words while reading and keep a vocabulary notebook.",
    opens: { onClick: () => {} },
    action: <Toggle aria-label="Use Dictionary" checked onChange={() => {}} />,
  },
};
