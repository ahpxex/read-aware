/**
 * The Account page's device list as the desktop app runs it: the group, the
 * connection it reads (the stored sync profile, `sync_profile_get`) and the
 * scheduler's status (`driveSyncStatus`), with the relay standing in for the
 * account's devices (`listDevices`, `signOutDevice`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import type { AccountDevice } from "@read-aware/core";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { driveSyncStatus, type SyncStatusDriver } from "@tests/helpers/sync-status";
import { relayProfile } from "@/features/sync/components/sync.fixtures";
import { RelayError } from "@/platform/sync/relay-client";
import { AccountDevicesGroup } from "./AccountDevicesGroup";

const device = (id: string, name: string, current = false): AccountDevice => ({
  id,
  name,
  platform: current ? "macos" : "ios",
  createdAt: "2026-10-01T00:00:00.000Z",
  lastSeenAt: new Date().toISOString(),
  current,
});
const mac = device("mac", "Ada's MacBook Pro", true);
const phone = device("phone", "iPhone");

let app: AppDom;
let sync: SyncStatusDriver;
let reachable: boolean;
let devices: AccountDevice[];
let listReads: number;
let signOut: (id: string) => Promise<void>;

beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("sync_profile_get", relayProfile);
  reachable = true;
  devices = [mac, phone];
  listReads = 0;
  signOut = async (id) => {
    devices = devices.filter((entry) => entry.id !== id);
  };
  sync = driveSyncStatus(
    { accountConnected: true, backend: "relay", lastSyncAt: 1_000 },
    {
      listDevices: async () => {
        listReads++;
        if (!reachable) throw new TypeError("Failed to fetch");
        return devices;
      },
      signOutDevice: (id: string) => signOut(id),
    },
  );
});
afterEach(async () => {
  sync.restore();
  await app.cleanup();
});

const OFFLINE = "Can't reach the sync server. It will retry automatically.";

test("a device list the relay could not give is read again when the network comes back", async () => {
  reachable = false;
  await app.render(<AccountDevicesGroup />);
  await app.screen.findByText(OFFLINE);

  reachable = true;
  await act(async () => void app.window.dispatchEvent(new app.window.Event("online")));

  await app.screen.findByRole("listitem", { name: "iPhone" });
  expect(app.screen.queryByText(OFFLINE)).toBeNull();
});

test("a device list the relay could not give is read again once a sync cycle reaches the relay", async () => {
  reachable = false;
  await app.render(<AccountDevicesGroup />);
  await app.screen.findByText(OFFLINE);

  // The relay was down while the device stayed online: no `online` event.
  reachable = true;
  await sync.completeCycle();

  await app.screen.findByRole("listitem", { name: "iPhone" });
});

test("a device list already read is not read again on every cycle", async () => {
  await app.render(<AccountDevicesGroup />);
  await app.screen.findByRole("listitem", { name: "iPhone" });

  await sync.completeCycle();
  await act(async () => void app.window.dispatchEvent(new app.window.Event("online")));
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(listReads).toBe(1);
});

test("a sign-out the relay refuses says why and keeps the device listed", async () => {
  signOut = async () => {
    throw new RelayError(503, "upstream connect error");
  };
  await app.render(<AccountDevicesGroup />);
  await app.user.click(await app.screen.findByRole("button", { name: "Sign out iPhone" }));
  await app.screen.findByRole("dialog", { name: "Sign out iPhone?" });

  // The row's button is named for its device; the dialog's confirms.
  await app.user.click(app.screen.getByRole("button", { name: "Sign out" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn't sign that device out.");
  expect(toast.textContent).toContain("The sync server is temporarily unavailable.");
  expect(toast.textContent).not.toContain("upstream");
  expect(app.screen.getByRole("listitem", { name: "iPhone" })).toBeDefined();
});

test("a signed-out device leaves the list", async () => {
  await app.render(<AccountDevicesGroup />);
  await app.user.click(await app.screen.findByRole("button", { name: "Sign out iPhone" }));
  await app.screen.findByRole("dialog", { name: "Sign out iPhone?" });

  // The row's button is named for its device; the dialog's confirms.
  await app.user.click(app.screen.getByRole("button", { name: "Sign out" }));

  await eventually(() => expect(app.screen.queryByRole("listitem", { name: "iPhone" })).toBeNull());
  expect(app.screen.getByRole("listitem", { name: "Ada's MacBook Pro" })).toBeDefined();
});
