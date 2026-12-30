import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./Button";
import { Plate } from "./Plate";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./SettingsRow";
import { Toggle } from "./Toggle";

const meta = {
  title: "Design System/Components/SettingsGroup",
  component: SettingsGroup,
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SettingsGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A titled cluster of rows with controls — the standard settings composition. */
export const Default: Story = {
  args: {
    title: "Desktop integration",
    children: (
      <>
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
          title="Automatic updates"
          description="Download and install updates in the background."
          control={<Toggle aria-label="Automatic updates" checked onChange={() => {}} />}
        />
      </>
    ),
  },
};

/** Something beside the title: a count, or a quiet way to do one thing to all of the rows. */
export const WithAside: Story = {
  args: {
    title: "Devices",
    aside: <span className="font-sans text-caption text-fg-subtle">2</span>,
    children: (
      <>
        <SettingsRow title="MacBook Pro" control="This device" />
        <SettingsRow title="iPhone" control="Read 3 hours ago" />
      </>
    ),
  },
};

/** A note the reader needs before the rows, in small print between the title and the plate. */
export const WithDescription: Story = {
  args: {
    title: "Diagnostics",
    description: "You see everything in a report before it is sent or saved.",
    children: (
      <>
        <SettingsRow
          title="Report a problem"
          control={
            <Button variant="outline" size="xs">
              Send report…
            </Button>
          }
        />
        <SettingsRow title="More diagnostics" opens={{ onClick: () => {} }} />
      </>
    ),
  },
};

/** What is not a row stands in a block of the plate. */
export const WithBlock: Story = {
  args: {
    title: "Fonts",
    hint: "Fonts you add here are offered wherever a font is chosen.",
    children: (
      <Plate.Block>
        <p className="font-serif text-lg text-fg">The quick brown fox</p>
      </Plate.Block>
    ),
  },
};
