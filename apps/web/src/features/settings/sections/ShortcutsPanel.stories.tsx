import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { ShortcutsPanel } from "./ShortcutsPanel";

const meta = {
  title: "Interface/Settings/ShortcutsPanel",
  component: ShortcutsPanel,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ShortcutsPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The shortcuts section on jotai defaults: every category with its default
    chords, no overrides. Rebinding uses the settings domain and this
    Storybook origin's localStorage fallback, not the desktop database. */
export const Default: Story = {};

/** Windows and Linux name their keys in words, which are the text a button is asked for by. */
export const KeysInWords: Story = {
  beforeEach: () => {
    const own = Object.getOwnPropertyDescriptor(navigator, "platform");
    Object.defineProperty(navigator, "platform", { configurable: true, value: "Win32" });
    return () => {
      if (own) Object.defineProperty(navigator, "platform", own);
      else Reflect.deleteProperty(navigator, "platform");
    };
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Rebind Open search: Ctrl K" })).toHaveTextContent("Ctrl K");
  },
};
