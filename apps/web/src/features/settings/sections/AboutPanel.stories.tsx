import type { Meta, StoryObj } from "@storybook/react-vite";
import { seed, withAtoms } from "@/story-support/atoms";
import type { SoftwareUpdateState } from "@/features/update/state/software-update";
import { softwareUpdateAtom } from "@/features/update/state/software-update";
import { onSettingsPage } from "@/story-support/settings-page";
import { AboutPanel } from "./AboutPanel";

const base: SoftwareUpdateState = {
  phase: "idle",
  currentVersion: "0.6.0",
  availableVersion: null,
  progress: null,
  errorStage: null,
  errorCode: null,
  installedVersion: null,
};

const updateState = (patch: Partial<SoftwareUpdateState>) => withAtoms(seed(softwareUpdateAtom, { ...base, ...patch }));

/**
 * Settings → About: the app with its version and update control, the update rows
 * (whose states are in the UpdateRows stories), diagnostics and the project's links.
 *
 * The version line pairs the number with its minor series' codename when it
 * has one. Update state lives in an atom, so the stories seed it; the build
 * label is derived from the running platform, which in Storybook is the web
 * shell.
 */
const meta = {
  title: "Interface/Settings/AboutPanel",
  component: AboutPanel,
  parameters: { layout: "fullscreen" },
  decorators: [updateState({})],
} satisfies Meta<typeof AboutPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** A version with no codename in the registry — the number stands alone. */
export const VersionWithoutCodename: Story = {
  decorators: [updateState({ currentVersion: "0.3.0" })],
};

/** No version could be read (the web shell) — the unknown label stands in. */
export const UnknownVersion: Story = {
  decorators: [updateState({ currentVersion: null })],
};

/** One level down: a report kept as a file. The log folder and the library check are the desktop app's own. */
export const MoreDiagnostics: Story = { decorators: [onSettingsPage("about/diagnostics")] };
