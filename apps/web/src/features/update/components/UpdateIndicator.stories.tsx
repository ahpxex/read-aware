import type { Meta, StoryObj } from "@storybook/react-vite";
import { seed, withAtoms } from "@/story-support/atoms";
import type { SoftwareUpdateState } from "../state/software-update";
import { softwareUpdateAtom } from "../state/software-update";
import { UpdateIndicator } from "./UpdateIndicator";

const base: SoftwareUpdateState = {
  phase: "idle",
  currentVersion: "0.5.2",
  availableVersion: null,
  progress: null,
  errorStage: null,
  errorCode: null,
  installedVersion: null,
};

/** Seeds the update state the indicator reads. */
const updateState = (patch: Partial<SoftwareUpdateState>) => withAtoms(seed(softwareUpdateAtom, { ...base, ...patch }));

/**
 * The header's update chip.
 *
 * It is deliberately absent most of the time: idle, checking and up-to-date all
 * render nothing, because an update surface that is always present is just
 * noise. Only a ready, running, or failed *install* earns a line — and the
 * failed-check case stays silent too, since a failed check is not the user's
 * problem to act on.
 */
const meta = {
  title: "Interface/Update/UpdateIndicator",
  component: UpdateIndicator,
  parameters: { layout: "centered" },
  decorators: [
    (Story) => (
      <div className="flex w-[26rem] items-center rounded-surface border border-border bg-surface px-3 py-2">
        <Story />
        <span className="ml-auto text-sm text-fg-subtle">Library</span>
      </div>
    ),
  ],
} satisfies Meta<typeof UpdateIndicator>;

export default meta;
type Story = StoryObj<typeof meta>;

/** An update is ready to install; the version rides in the tooltip. */
export const Available: Story = {
  decorators: [updateState({ phase: "available", availableVersion: "0.6.0" })],
};

/** Downloading, with a percentage. */
export const Downloading: Story = {
  decorators: [updateState({ phase: "downloading", availableVersion: "0.6.0", progress: 42 })],
};

/** Downloading before any progress has been reported — no invented number. */
export const DownloadingWithoutProgress: Story = {
  decorators: [updateState({ phase: "downloading", availableVersion: "0.6.0" })],
};

/** Installing: the action is disabled but the chip stays legible. */
export const Installing: Story = {
  decorators: [updateState({ phase: "installing", availableVersion: "0.6.0" })],
};

/** Android's permission gate, which still reads as "ready to install". */
export const PermissionRequired: Story = {
  decorators: [updateState({ phase: "permission-required", availableVersion: "0.6.0" })],
};

/** The OS installer is open; the app is waiting on it. */
export const InstallerOpen: Story = {
  decorators: [updateState({ phase: "installer-open", availableVersion: "0.6.0" })],
};

/**
 * An install the connection broke. The tooltip says why; clicking re-checks,
 * which parks a fresh update to install, rather than blindly retrying.
 */
export const InstallFailed: Story = {
  decorators: [
    updateState({
      phase: "error",
      errorStage: "install",
      errorCode: "update/network",
      availableVersion: "0.6.0",
    }),
  ],
};

/**
 * An install the release itself failed (it did not pass verification).
 * Trying again cannot help, so the chip offers no retry: it says the update
 * failed and leads to Settings → About.
 */
export const InstallFailedFinal: Story = {
  decorators: [
    updateState({
      phase: "error",
      errorStage: "install",
      errorCode: "update/invalid-release",
      availableVersion: "0.6.0",
    }),
  ],
};

/**
 * Installed and waiting for the app to restart into it — what the chip shows
 * when the reader restarts later. Clicking restarts; nothing downloads again.
 */
export const RestartRequired: Story = {
  decorators: [updateState({ phase: "restart-required", availableVersion: "0.6.0", installedVersion: "0.6.0" })],
};

/**
 * The system refused the restart. The install did not fail, so the chip still
 * offers the restart, flags the failure, and says why in its tooltip.
 */
export const RestartFailed: Story = {
  decorators: [
    updateState({
      phase: "restart-required",
      availableVersion: "0.6.0",
      installedVersion: "0.6.0",
      errorStage: "restart",
      errorCode: "update/restart-failed",
    }),
  ],
};

/** Idle: nothing rendered at all. */
export const IdleIsSilent: Story = {
  decorators: [updateState({ phase: "idle" })],
};

/** Checking is background work, so it says nothing. */
export const CheckingIsSilent: Story = {
  decorators: [updateState({ phase: "checking" })],
};

/** Up to date is not news either. */
export const UpToDateIsSilent: Story = {
  decorators: [updateState({ phase: "up-to-date" })],
};

/**
 * A failed *check* stays silent — unlike a failed install, there is nothing
 * for the reader to act on.
 */
export const CheckFailureIsSilent: Story = {
  decorators: [updateState({ phase: "error", errorStage: "check" })],
};
