import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChoiceGroup } from "./ChoiceGroup";
import { Plate } from "./Plate";
import { Select } from "./Select";
import { SettingsRow } from "./SettingsRow";
import { Slider } from "./Slider";
import { SpecimenGroup } from "./SpecimenGroup";
import { SwatchGroup } from "./SwatchGroup";
import { TextFieldRow } from "./TextFieldRow";
import { TimeField } from "./TimeField";
import { Toggle } from "./Toggle";

/** The ground a group of settings stands on; `SettingsGroup` puts a name over it. */
const meta = {
  title: "Design System/Components/Plate",
  component: Plate,
  args: { children: null },
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Plate>;

export default meta;
type Story = StoryObj<typeof meta>;

const nothing = () => {};

/** Rows of every kind of control, told apart by the room each has: their labels start and their controls end on one line. */
export const Rows: Story = {
  args: {
    children: (
      <>
        <SettingsRow
          title="Launch at startup"
          control={<Toggle aria-label="Launch at startup" checked onChange={nothing} />}
        />
        <SettingsRow
          title="Language"
          control={
            <Select
              variant="row"
              ariaLabel="Language"
              value="en"
              options={[
                { value: "en", label: "English" },
                { value: "fr", label: "Français" },
              ]}
              onChange={nothing}
            />
          }
        />
        <ChoiceGroup
          layout="row"
          label="Update channel"
          value="stable"
          options={[
            { value: "stable", label: "Stable" },
            { value: "beta", label: "Beta" },
          ]}
          onChange={nothing}
        />
        <SwatchGroup
          layout="row"
          label="Page color"
          value="light"
          options={[
            { value: "light", label: "Light", colors: { background: "#fafaf9", foreground: "#1c1917" } },
            { value: "sepia", label: "Sepia", colors: { background: "#f1e2c9", foreground: "#2e251d" } },
            { value: "dark", label: "Dark", colors: { background: "#1c1917", foreground: "#e7e5e4" } },
          ]}
          onChange={nothing}
        />
        <SpecimenGroup
          layout="row"
          label="Font size"
          value="medium"
          options={[14, 18, 23].map((size, index) => ({
            value: ["small", "medium", "large"][index]!,
            label: ["Small", "Medium", "Large"][index]!,
            specimen: (
              <span className="font-serif" style={{ fontSize: size }}>
                A
              </span>
            ),
          }))}
          onChange={nothing}
        />
        <Slider
          layout="row"
          label="Page margins"
          min={0}
          max={25}
          step={1}
          value={8}
          formatValue={(v) => `${v}%`}
          onChange={nothing}
        />
        <TextFieldRow
          label="Server URL"
          hint="Where your library is kept."
          placeholder="https://…"
          value=""
          onChange={nothing}
        />
        <SettingsRow
          title="Remind me at"
          control={<TimeField variant="row" label="Remind me at" value="21:00" onChange={nothing} />}
        />
        <SettingsRow title="Web search" control="Off" opens={{ onClick: nothing }} />
      </>
    ),
  },
};

/** What is not a row stands in a block: a paragraph, a list, a picture. */
export const Block: Story = {
  args: {
    children: (
      <Plate.Block>
        <p className="font-serif text-lg text-fg">In my younger and more vulnerable years…</p>
      </Plate.Block>
    ),
  },
};

/** Content that reaches the plate's edges. */
export const Flush: Story = {
  args: { flush: true, children: <div className="h-40 bg-fill" /> },
};
