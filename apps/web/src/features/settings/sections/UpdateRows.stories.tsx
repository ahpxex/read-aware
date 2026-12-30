import type { Meta, StoryObj } from "@storybook/react-vite";
import { SettingsGroup } from "@read-aware/ui";
import { seed, withAtoms } from "@/story-support/atoms";
import type { SoftwareUpdateState } from "@/features/update/state/software-update";
import { softwareUpdateAtom } from "@/features/update/state/software-update";
import { useGeneralPreferences } from "../hooks/useGeneralSettings";
import { AboutOpening } from "../components/AboutOpening";
import { UpdateRows } from "./UpdateRows";

function Updates() {
  const general = useGeneralPreferences();
  return (
    <div className="space-y-6.5">
      <AboutOpening />
      <SettingsGroup title="Updates">
        <UpdateRows general={general} />
      </SettingsGroup>
    </div>
  );
}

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
 * The updates in Settings → About: the version with its check/install control, what the
 * app does about updates by itself, and the channel. Update state lives in an atom, so the stories seed it.
 */
const meta = {
  title: "Interface/Settings/UpdateRows",
  component: Updates,
  parameters: { layout: "padded" },
  decorators: [
    updateState({}),
    (Story) => (
      <div className="mx-auto max-w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Updates>;

export default meta;
type Story = StoryObj<typeof meta>;

/** At rest, before any check has run. */
export const Idle: Story = {};

/** A check in flight. */
export const Checking: Story = {
  decorators: [updateState({ phase: "checking" })],
};

/** Already current — the check ran and found nothing. */
export const UpToDate: Story = {
  decorators: [updateState({ phase: "up-to-date" })],
};

/** An update is available to install. */
export const UpdateAvailable: Story = {
  decorators: [updateState({ phase: "available", availableVersion: "0.6.1" })],
};

/** Downloading, with progress. */
export const Downloading: Story = {
  decorators: [updateState({ phase: "downloading", availableVersion: "0.6.1", progress: 63 })],
};

/** Installing. */
export const Installing: Story = {
  decorators: [updateState({ phase: "installing", availableVersion: "0.6.1" })],
};

/** Installed and waiting for a restart; the control restarts the app into it. */
export const RestartRequired: Story = {
  decorators: [updateState({ phase: "restart-required", availableVersion: "0.6.1", installedVersion: "0.6.1" })],
};

/** The system refused the restart: the update stays installed, the status says why, and Restart now tries again. */
export const RestartFailed: Story = {
  decorators: [
    updateState({
      phase: "restart-required",
      availableVersion: "0.6.1",
      installedVersion: "0.6.1",
      errorStage: "restart",
      errorCode: "update/restart-failed",
    }),
  ],
};

/**
 * A failed check, which surfaces here even though the header stays silent,
 * saying why (here: the update server could not be reached).
 */
export const CheckFailed: Story = {
  decorators: [updateState({ phase: "error", errorStage: "check", errorCode: "update/network" })],
};

/** A failure with no updater reason to name (a lost answer): only that it failed. */
export const CheckFailedWithoutReason: Story = {
  decorators: [updateState({ phase: "error", errorStage: "check" })],
};
