/**
 * What a signed-in reader sees of sync while it runs, as the desktop app
 * shows it: the header's sync chip and its popover, the Status row of
 * Settings → Data & Sync, and the app-wide notice a limit raises. Under them
 * run the app's own scheduler, sync engine and relay client against the
 * relay's own router (`installRelay`); only the native store is a stand-in
 * (`installSyncDevice`). An outage is the relay's answer at its HTTP
 * boundary (`relay.network.inject`), a cycle in progress a request held on
 * its way (`relay.network.hold`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore, useAtom } from "jotai";
import { act } from "react";
import { installAppDom, TEST_DEVICE, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { installSyncDevice, type SyncDevice } from "@tests/helpers/sync-device";
import { installRelay, type NetworkFault, type Peer, type RelayRoute, type TestRelay } from "@tests/helpers/sync-relay";
import { SyncLimitToast } from "@/components/SyncLimitToast";
import { SyncIndicator } from "@/features/sync";
import { localDeviceId } from "@/platform/domain-events";
import type { PlainEvent } from "@/platform/sync-envelope";
import { settingsOpenAtom, settingsSectionRequestAtom } from "@/state/ui";
import { SettingsDialog } from "../SettingsDialog";

let app: AppDom;
let relay: TestRelay;
let device: SyncDevice;

beforeEach(async () => {
  app = await installAppDom();
  // The window starts with Settings closed, on no page in particular.
  getDefaultStore().set(settingsOpenAtom, false);
  getDefaultStore().set(settingsSectionRequestAtom, null);
  relay = installRelay();
  device = await installSyncDevice(app.native);
  // The rest of Settings and the shell, which this suite does not exercise.
  app.native
    .answer("desktop_startup_enabled", false)
    .answer("library_load", [])
    .answer("plugin:path|resolve_directory", "/Users/reader/Library/Application Support/ReadAware")
    .answer("ai_chat_list", [])
    .answer("context_bundle_history", ({ query }: { query: { kind: string; scope: unknown } }) => ({
      selector: { kind: query.kind, scope: query.scope },
      items: [],
      offset: 0,
      nextOffset: null,
      total: 0,
      revision: `cbhist1:${"0".repeat(64)}`,
    }));
});
afterEach(async () => {
  relay.network.releaseHolds();
  await device?.stop();
  await app.cleanup();
  relay.restore();
});

const EMAIL = "reader@example.com";

/** The window's parts that speak about sync: the header's chip, the app-wide notices, Settings. */
function Shell() {
  const [open, setOpen] = useAtom(settingsOpenAtom);
  return (
    <>
      <header>
        <SyncIndicator />
        {/* The header's settings button, as the app's header has it. */}
        <button type="button" onClick={() => setOpen(true)}>
          Settings
        </button>
      </header>
      <SyncLimitToast />
      <SettingsDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** The reader's phone, which set the account up, and this device signed in to it at an earlier launch. */
async function signedIn(): Promise<Peer> {
  const phone = await relay.peer(EMAIL, "Reader's iPhone");
  await phone.publishKeys("correct horse battery");
  const own = await relay.peer(EMAIL, "Reader's MacBook Pro");
  await device.signedInAs(phone, own.session);
  return phone;
}

/** The app starts: the scheduler runs its first cycle, the window shows. */
async function launch() {
  await device.boot();
  await app.render(<Shell />);
}

async function launchSignedIn(): Promise<Peer> {
  const phone = await signedIn();
  await launch();
  return phone;
}

/** The app's own event pushes, not the doorbell's ticket under the same prefix. */
const PUSH: RelayRoute = { method: "POST", path: /^\/v1\/events(\?|$)/ };
const PULL: RelayRoute = { method: "GET", path: /^\/v1\/events(\?|$)/ };

/** Settings → Data & Sync, from the header. */
async function openDataSync() {
  await app.user.click(app.screen.getByRole("button", { name: "Settings" }));
  await app.user.click(await app.screen.findByRole("button", { name: "Data & Sync" }));
  return app.screen.findByRole("heading", { name: "Data & Sync" });
}

/** A change, written on this device unless another one is named. */
const note = (id: string, wallMs: number, deviceId = TEST_DEVICE.deviceId): PlainEvent => ({
  id,
  type: "shelf.created",
  hlc: { wallMs, counter: 0, deviceId },
  payload: { shelfId: id, name: `Shelf ${id}` },
});

const lastSynced = () => app.screen.findByText(/^Last synced /, undefined, { timeout: 3_000 });

test("a sync run reads the same in the header and on Data & Sync, from sending to last synced", async () => {
  device.queue(note("evt-1", 1_755_000_000_001));
  device.queue(note("evt-2", 1_755_000_000_002));
  const phone = await signedIn();
  await phone.push([note("evt-phone", 1_755_000_000_000, "device-phone")]);
  const push = relay.network.hold(PUSH);
  await launch();
  await push.arrived;

  // A cycle long enough to notice: the chip comes up, and its popover says
  // what is moving and what still waits.
  const chip = await app.screen.findByRole("button", { name: /Syncing/ }, { timeout: 2_000 });
  await app.user.click(chip);
  expect(await app.screen.findByText("Sending changes… 0 sent")).toBeDefined();
  expect(await app.screen.findByText("Waiting to send: 2 changes, 0 files")).toBeDefined();

  // The popover leads to the page that holds the details.
  await app.user.click(app.screen.getByRole("button", { name: "Sync settings" }));
  await app.screen.findByRole("heading", { name: "Data & Sync" });
  const settings = app.within(app.screen.getByRole("dialog", { name: "Settings" }));
  expect(await settings.findByText(/^Syncing… 0%/)).toBeDefined();
  expect((settings.getByRole("button", { name: "Syncing…" }) as HTMLButtonElement).disabled).toBe(true);

  push.release();

  // Sent, then received from the other device, then done.
  expect(await lastSynced()).toBeDefined();
  expect(app.screen.queryByText(/Waiting to send/)).toBeNull();
  expect((app.screen.getByRole("button", { name: "Sync now" }) as HTMLButtonElement).disabled).toBe(false);
  expect(new Set(device.pushed.keys())).toEqual(new Set(["evt-1", "evt-2"]));
  expect(device.applied.map((event) => event.id)).toContain("evt-phone");
  // The chip leaves once the run is over (after its minimum time on screen).
  await eventually(() => expect(app.screen.queryByRole("button", { name: /Syncing/ })).toBeNull(), {
    timeout: 3_000,
  });
}, 15_000);

test("the header popover kept open through a run says what the run moved", async () => {
  // This device's own change, stamped with the identity the app runs as: the
  // app reads it once per process, so an earlier suite may have set another.
  device.queue(note("evt-1", 1_755_000_000_001, await localDeviceId()));
  const phone = await signedIn();
  await phone.push([
    note("evt-a", 1_755_000_000_000, "device-phone"),
    note("evt-b", 1_755_000_000_003, "device-phone"),
  ]);
  const pull = relay.network.hold(PULL);
  await launch();
  await pull.arrived;
  await app.user.click(await app.screen.findByRole("button", { name: /Syncing/ }, { timeout: 2_000 }));
  // Waiting on the relay's answer is part of receiving, not of the stage before.
  expect(await app.screen.findByText("Receiving changes… 0 merged")).toBeDefined();
  expect(app.screen.queryByText(/Transferring files/)).toBeNull();

  pull.release();

  // The pull brings this device's own change back with the phone's two;
  // only the phone's are something it received.
  expect(
    await app.screen.findByText("Last cycle: 2 received · 1 sent · 0 files", undefined, { timeout: 3_000 }),
  ).toBeDefined();
  expect(device.applied.map((event) => event.id)).toEqual(expect.arrayContaining(["evt-a", "evt-b"]));
  expect(app.screen.getByText(/^Last synced /)).toBeDefined();
}, 15_000);

test("Sync now brings in what another device wrote", async () => {
  const phone = await launchSignedIn();
  await openDataSync();
  await lastSynced();
  await phone.push([note("evt-phone", 1_755_000_000_000, "device-phone")]);

  await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));

  await eventually(() => expect(device.applied.map((event) => event.id)).toContain("evt-phone"), { timeout: 3_000 });
  expect(await lastSynced()).toBeDefined();
}, 15_000);

test("another device's write rings the doorbell, and this device pulls it without being asked", async () => {
  const phone = await launchSignedIn();
  await eventually(() => expect(relay.openDoorbells).toBe(1), { timeout: 3_000 });
  await phone.push([note("evt-phone", 1_755_000_000_000, "device-phone")]);

  relay.ring();

  await eventually(() => expect(device.applied.map((event) => event.id)).toContain("evt-phone"), { timeout: 3_000 });
}, 15_000);

/**
 * Every failure a cycle can end in that the reader is told about, as the
 * relay (or the network) produces it, with the Status row's words and what
 * the row offers: Sync now where trying again can pass, the fix where it
 * can't, nothing where there is no fix to lead to.
 */
const failures: Array<{
  name: string;
  route: RelayRoute;
  fault: NetworkFault;
  says: string;
  offers: "Sync now" | "See plan" | "Open Account" | null;
}> = [
  {
    name: "the network is gone",
    route: { path: "/v1/" },
    fault: { kind: "drop" },
    says: "Can't reach the sync server. It will retry automatically.",
    offers: "Sync now",
  },
  {
    name: "the server is down",
    route: PULL,
    fault: { kind: "status", status: 503 },
    says: "The sync server is temporarily unavailable. It will retry automatically.",
    offers: "Sync now",
  },
  {
    name: "the server limits requests",
    route: PULL,
    fault: { kind: "status", status: 429, code: "relay/rate-limited", retryAfterSeconds: 600 },
    says: "Syncing is being rate-limited. It will retry automatically.",
    offers: "Sync now",
  },
  {
    name: "another service answers on the relay's address",
    route: PULL,
    fault: { kind: "html" },
    says: "Another service is answering in place of the sync server, usually a proxy or firewall on this network. Syncing resumes on a network that reaches it.",
    offers: null,
  },
  {
    name: "the network sends the request to its sign-in page",
    route: PULL,
    fault: { kind: "sign-in-page" },
    says: "Can't reach the sync server. It will retry automatically.",
    offers: "Sync now",
  },
  {
    name: "the account's synced reading data is at its limit",
    route: PUSH,
    fault: {
      kind: "status",
      status: 413,
      code: "relay/record-quota-exceeded",
      error: "account blob quota for reading data exceeded",
    },
    says: "Your synced reading data has reached its fair-use limit. Reading keeps working; new notes and progress wait on this device until there's room.",
    offers: "See plan",
  },
  {
    name: "the relay refuses the account",
    route: PULL,
    fault: { kind: "status", status: 403, code: "relay/forbidden" },
    says: "Your sync session has expired. Sign in again.",
    offers: "Open Account",
  },
];

for (const failure of failures) {
  test(`a sync that fails because ${failure.name} says so on Data & Sync`, async () => {
    device.queue(note("evt-1", 1_755_000_000_001));
    relay.network.inject(failure.route, failure.fault);
    await launchSignedIn();
    await openDataSync();

    expect(await app.screen.findByText(failure.says, undefined, { timeout: 3_000 })).toBeDefined();
    const status = app.within(app.screen.getByRole("dialog", { name: "Settings" }));
    for (const offer of ["Sync now", "See plan", "Open Account"])
      expect(status.queryByRole("button", { name: offer }) !== null).toBe(offer === failure.offers);
    if (failure.offers === "See plan" || failure.offers === "Open Account") {
      await app.user.click(status.getByRole("button", { name: failure.offers }));
      expect(await app.screen.findByRole("heading", { name: "Account" })).toBeDefined();
    }
    // The cycle's raw failure stays in the log.
    expect(app.screen.queryByText(/status \d{3}|TypeError/)).toBeNull();
  }, 15_000);
}

test("a Sync now the server is down for is reported as a failed action, with the cause", async () => {
  await launchSignedIn();
  await openDataSync();
  await lastSynced();
  relay.network.inject(PULL, { kind: "status", status: 502, error: "bad gateway" });

  await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Error");
  expect(toast.textContent).toContain("The sync server is temporarily unavailable. It will retry automatically.");
  expect(toast.textContent).not.toContain("bad gateway");
}, 15_000);

test("an offline device syncs again as soon as the network is back", async () => {
  const undo = relay.network.inject({ path: "/v1/" }, { kind: "drop" });
  await launchSignedIn();
  await openDataSync();
  await app.screen.findByText("Can't reach the sync server. It will retry automatically.", undefined, {
    timeout: 3_000,
  });

  undo();
  await act(async () => {
    app.window.dispatchEvent(new app.window.Event("online"));
  });

  expect(await lastSynced()).toBeDefined();
  expect(app.screen.queryByText(/Can't reach the sync server/)).toBeNull();
}, 15_000);

test("a window brought back to the front catches up on what it missed", async () => {
  const phone = await launchSignedIn();
  await openDataSync();
  await lastSynced();
  await phone.push([note("evt-phone", 1_755_000_000_000, "device-phone")]);

  await act(async () => {
    app.window.dispatchEvent(new app.window.Event("focus"));
  });

  await eventually(() => expect(device.applied.map((event) => event.id)).toContain("evt-phone"), { timeout: 3_000 });
}, 15_000);

test("a rate-limited sync comes back when the server said it could", async () => {
  const undo = relay.network.inject(PULL, {
    kind: "status",
    status: 429,
    code: "relay/rate-limited",
    retryAfterSeconds: 1,
  });
  await launchSignedIn();
  await openDataSync();
  await app.screen.findByText("Syncing is being rate-limited. It will retry automatically.", undefined, {
    timeout: 3_000,
  });
  undo();

  // No click: the scheduler waits out the server's Retry-After, then runs.
  expect(await app.screen.findByText(/^Last synced /, undefined, { timeout: 4_000 })).toBeDefined();
}, 15_000);

test("a session the relay no longer accepts pauses sync and leads to the Account page", async () => {
  const phone = await launchSignedIn();
  await openDataSync();
  await lastSynced();
  // Signed out from the phone's device list.
  const [own] = (await phone.devices()).filter((entry) => !entry.current);
  await phone.signOut(own!.id);

  await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));

  expect(
    await app.screen.findByText("Paused — this device needs to sign in again. Everything here is safe.", undefined, {
      timeout: 3_000,
    }),
  ).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Sync now" })).toBeNull();
  await app.user.click(app.screen.getByRole("button", { name: "Open Account" }));
  expect(await app.screen.findByRole("heading", { name: "Account" })).toBeDefined();
}, 15_000);

test("a library the relay holds no more of raises one notice that leads to the plan", async () => {
  relay.restore();
  // An account that may hold only the one event the phone already wrote.
  relay = installRelay({ maxAccountEvents: 1 });
  device.queue(note("evt-1", 1_755_000_000_001));
  const phone = await signedIn();
  await phone.push([note("evt-phone", 1_755_000_000_000, "device-phone")]);
  await launch();

  const notice = await app.screen.findByRole("status", undefined, { timeout: 3_000 });
  expect(notice.textContent).toContain("Your library space is full");
  expect(notice.textContent).toContain("Reading and downloads keep working.");
  // What other devices wrote still arrives.
  await eventually(() => expect(device.applied.map((event) => event.id)).toContain("evt-phone"), { timeout: 3_000 });

  await app.user.click(app.within(notice).getByRole("button", { name: "See plan" }));
  expect(await app.screen.findByRole("heading", { name: "Account" })).toBeDefined();
  expect(device.outbox.map((event) => event.id)).toEqual(["evt-1"]);
}, 15_000);

test("synced reading data at its limit raises the reading-data notice and says so on Data & Sync", async () => {
  device.queue(note("evt-1", 1_755_000_000_001));
  relay.network.inject(PUSH, {
    kind: "status",
    status: 413,
    code: "relay/record-quota-exceeded",
    error: "account blob quota for reading data exceeded",
  });
  await launchSignedIn();

  const notice = await app.screen.findByRole("status", undefined, { timeout: 3_000 });
  expect(notice.textContent).toContain("Your reading data has reached its limit");
  await app.user.click(app.within(notice).getByRole("button", { name: "Dismiss" }));
  await openDataSync();
  expect(
    await app.screen.findByText(
      "Your synced reading data has reached its fair-use limit. Reading keeps working; new notes and progress wait on this device until there's room.",
    ),
  ).toBeDefined();
}, 15_000);
