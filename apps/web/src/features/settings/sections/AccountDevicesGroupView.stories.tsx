import type { Meta, StoryObj } from "@storybook/react-vite";
import type { AccountDevice } from "@read-aware/core";
import { AccountDevicesGroupView } from "./AccountDevicesGroupView";

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function device(id: string, patch: Partial<AccountDevice>): AccountDevice {
  return {
    id,
    name: null,
    platform: null,
    createdAt: new Date(NOW - 90 * DAY).toISOString(),
    lastSeenAt: new Date(NOW).toISOString(),
    current: false,
    ...patch,
  };
}

const thisMac = device("0f3a", { name: "Ada's MacBook Pro", platform: "macos", current: true });
const iphone = device("51c2", {
  name: "iPhone",
  platform: "ios",
  lastSeenAt: new Date(NOW - 12 * MINUTE).toISOString(),
});
const ipad = device("7d19", { name: "iPad", platform: "ios", lastSeenAt: new Date(NOW - 3 * HOUR).toISOString() });
const pixel = device("a4e0", {
  name: "Google Pixel 8",
  platform: "android",
  lastSeenAt: new Date(NOW - 2 * DAY).toISOString(),
});
const studyPc = device("c8b7", {
  name: "DESKTOP-7Q3K9LM",
  platform: "windows",
  lastSeenAt: new Date(NOW - 40 * DAY).toISOString(),
});

/**
 * The account's devices — every device signed in to the ReadAware account,
 * this one first, the rest by when they were last active. Any of them can be
 * signed out; the confirmation names which.
 *
 * The container reads the list from the relay and runs the sign-out; these
 * stories pass the list and the dialog state in.
 */
const meta = {
  title: "Interface/Settings/AccountDevicesGroup",
  component: AccountDevicesGroupView,
  parameters: { layout: "padded" },
  args: {
    devices: { status: "ready", devices: [thisMac, iphone, ipad, pixel, studyPc] },
    now: NOW,
    onRetry: () => {},
    confirming: null,
    signingOut: false,
    onRequestSignOut: () => {},
    onCancelSignOut: () => {},
    onConfirmSignOut: () => {},
  },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AccountDevicesGroupView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Several devices: this one marked, the others with when they were last active. */
export const SeveralDevices: Story = {};

/** Only this device so far. */
export const OnlyThisDevice: Story = {
  args: { devices: { status: "ready", devices: [thisMac] } },
};

/**
 * Devices that signed in before devices named themselves, or whose platform
 * could not say: each is named by its platform, or as unnamed.
 */
export const UnnamedDevices: Story = {
  args: {
    devices: {
      status: "ready",
      devices: [
        thisMac,
        device("e001", { platform: "linux", lastSeenAt: new Date(NOW - 5 * MINUTE).toISOString() }),
        device("e002", { platform: "android", lastSeenAt: new Date(NOW - 6 * DAY).toISOString() }),
        device("e003", { lastSeenAt: new Date(NOW - 200 * DAY).toISOString() }),
      ],
    },
  },
};

/** The first read, before the relay answered. */
export const Loading: Story = {
  args: { devices: { status: "loading" } },
};

/** The read failed for a reason trying again can fix (offline): retry offered. */
export const LoadFailed: Story = {
  args: {
    devices: {
      status: "failed",
      message: "Can't reach the sync server. Check your connection; sync will retry automatically.",
      retryable: true,
    },
  },
};

/** The read failed for a reason retrying cannot fix: no retry offered. */
export const LoadFailedFinal: Story = {
  args: { devices: { status: "failed", message: "Couldn't load your devices.", retryable: false } },
};

/** Signing out another device asks first, naming it. */
export const ConfirmSignOut: Story = {
  args: { confirming: iphone },
};

/** Signing out this device is a disconnect: the copy says the library stays here. */
export const ConfirmSignOutThisDevice: Story = {
  args: { confirming: thisMac },
};

/** The sign-out is running: the confirmation is locked until it ends. */
export const SigningOut: Story = {
  args: { confirming: pixel, signingOut: true },
};
