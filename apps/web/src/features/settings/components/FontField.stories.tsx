import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, within } from "storybook/test";
import { seed, withAtoms } from "@/story-support/atoms";
import { installStoryFontDownloads } from "@/story-support/font-downloads";
import { snapshot } from "@/features/sync/components/sync.fixtures";
import { contributionKey } from "@/features/plugins/lib/plugin-types";
import { pluginFontsAtom } from "@/features/plugins/state/plugin-store";
import { CURATED_FONTS } from "../lib/curated-fonts";
import {
  toCuratedFont,
  toSystemFont,
  toUserFont,
  type ReaderFontFamily,
  type ReaderFontWeight,
} from "../lib/reader-settings";
import { userFontsAtom } from "../lib/user-fonts";
import type { UserFontEntry } from "@/domain/fonts";
import { FontField } from "./FontField";

/**
 * The component's props are a union (nullable selection or not), which
 * collapses to `never` if handed to `Meta<typeof FontField>` directly. The
 * stories therefore type themselves against one branch each.
 */
type FontFieldArgs = {
  value: ReaderFontFamily;
  onChange: (value: ReaderFontFamily) => void;
  fontWeight?: ReaderFontWeight;
  className?: string;
};

type NullableArgs = {
  value: ReaderFontFamily | null;
  onChange: (value: ReaderFontFamily | null) => void;
  defaultLabel: string;
  fontWeight?: ReaderFontWeight;
  className?: string;
};

const curated = toCuratedFont(CURATED_FONTS[0].id);

/**
 * The font selector shared by the reader's typography controls and the content
 * typography settings.
 *
 * One list in three sections: the curated fonts (downloaded on demand — the
 * field owns that progress) plus plugin-contributed faces, then the user's
 * imported files, then the fonts installed on the machine. System fonts are
 * enumerated over Tauri IPC, so in Storybook that section holds only a stored
 * system pick kept visible; the curated, plugin and imported paths render fully.
 *
 * `defaultLabel` is what opts a caller into a null selection, meaning
 * "whatever this surface uses by default". The reader has no such state, so
 * its variant keeps null out of `onChange` entirely — both are storied here.
 */
const meta = {
  title: "Interface/Settings/FontField",
  component: FontField,
  parameters: { layout: "padded" },
  args: { value: curated, onChange: () => {} },
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<FontFieldArgs>;

export default meta;
type Story = StoryObj<typeof meta>;
type NullableStory = StoryObj<NullableArgs>;

/** A curated font selected — the reader's variant, which cannot be null. */
export const CuratedFont: Story = {};

/** The nullable variant, sitting on its default choice. */
export const WithDefaultOption: NullableStory = {
  render: (args) => <FontField {...args} />,
  args: { value: null, defaultLabel: "App default", onChange: () => {} },
};

/**
 * A system font. Outside the desktop shell the machine's fonts cannot be
 * enumerated, so a stored system font still names itself rather than
 * disappearing from the field.
 */
export const SystemFont: Story = {
  args: { value: toSystemFont("Iowan Old Style") },
};

/** A plugin-contributed face, with the plugin registered. */
export const PluginFont: Story = {
  args: { value: "plugin:editorial-themes:pt-serif" as ReaderFontFamily },
  decorators: [
    withAtoms(
      seed(pluginFontsAtom, [
        {
          key: contributionKey("editorial-themes", "pt-serif"),
          pluginId: "editorial-themes",
          pluginName: "Editorial Themes",
          id: "pt-serif",
          family: "PT Serif",
          kind: "serif",
          files: [{ path: "fonts/PTSerif-Regular.woff2" }],
        },
      ]),
    ),
  ],
};

/**
 * A stored value whose plugin is gone (disabled or uninstalled). The field
 * keeps it selectable rather than silently switching the reader's font.
 */
export const StalePluginFont: Story = {
  args: { value: "plugin:removed:some-face" as ReaderFontFamily },
  decorators: [withAtoms(seed(pluginFontsAtom, []))],
};

/** A heavier weight preset, which changes which curated weights get fetched. */
export const BoldWeightPreset: Story = {
  args: { fontWeight: "bold" },
};

const sampleUserFonts: UserFontEntry[] = [
  {
    id: "a".repeat(64),
    name: "Alegreya Sans",
    format: "ttf",
    fileName: "AlegreyaSans-Regular.ttf",
    mimeType: "font/ttf",
    byteSize: 482_048,
    sha256: "a".repeat(64),
    blobKey: `userfont:${"a".repeat(64)}`,
    weight: 400,
    weightMax: null,
    italic: false,
    createdAt: "2025-01-01T00:00:00Z",
    bytesLocal: true,
  },
  {
    id: "b".repeat(64),
    name: "Source Han Serif SC",
    format: "otf",
    fileName: "SourceHanSerifSC.otf",
    mimeType: "font/otf",
    byteSize: 24_180_736,
    sha256: "b".repeat(64),
    blobKey: `userfont:${"b".repeat(64)}`,
    weight: 400,
    weightMax: null,
    italic: false,
    createdAt: "2025-01-02T00:00:00Z",
    // Bytes still syncing — the row shows its pending badge.
    bytesLocal: false,
  },
];

/**
 * Imported fonts sit in their own section: each option carries its file
 * facts and a removal button — a font whose bytes have not synced yet shows
 * a cloud badge rather than pretending to render. The popup's pinned footer
 * row holds the import action (desktop shells only).
 */
export const ImportedFonts: Story = {
  args: { value: toUserFont("a".repeat(64)) },
  decorators: [withAtoms(seed(userFontsAtom, sampleUserFonts))],
  beforeEach: () => installStoryFontDownloads(),
};

/**
 * This device's sync session was signed out elsewhere: the note under the
 * field says the imported fonts not here wait for a sign-in, and leads there.
 */
export const ImportedFontsAwaitSignIn: Story = {
  args: { value: toUserFont("a".repeat(64)) },
  decorators: [withAtoms(seed(userFontsAtom, sampleUserFonts))],
  beforeEach: () => installStoryFontDownloads({ status: snapshot({ state: "unauthenticated" }) }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/download once it’s signed in to sync again/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Open Account" })).toBeVisible();
  },
};

/**
 * All three sections populated: curated fonts, imported files, and the
 * installed list — which outside the desktop shell holds only the stored
 * system pick kept visible rather than silently dropping it.
 */
export const AllSections: Story = {
  args: { value: toSystemFont("Iowan Old Style") },
  decorators: [withAtoms(seed(userFontsAtom, sampleUserFonts))],
  beforeEach: () => installStoryFontDownloads(),
};

/** Wired up, so switching fonts (and any curated download) can be watched. */
export const Interactive: Story = {
  render: function Interactive({ fontWeight, className }) {
    const [value, setValue] = useState<ReaderFontFamily>(curated);
    return (
      <>
        <FontField value={value} onChange={setValue} fontWeight={fontWeight} className={className} />
        <p className="mt-3 text-caption text-fg-subtle">
          selected: <code>{value}</code>
        </p>
      </>
    );
  },
};
