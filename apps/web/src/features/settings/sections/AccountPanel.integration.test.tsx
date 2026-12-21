/**
 * Settings → Account as the desktop app runs it, end to end within the web
 * app: the page, the connect dialog, the connection hook, the sync scheduler
 * and engine, and the relay client — over the native shell for this device's
 * store (`installSyncDevice`) and the relay's own router for the server
 * (`installRelay`). Nothing between the page and the relay's HTTP API is a
 * stand-in, so what a reader sees after signing in, being signed out from
 * another device or losing the relay is what the app does.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { installSyncDevice, settle, type SyncDevice } from "@tests/helpers/sync-device";
import { installRelay, type Peer, type TestRelay } from "@tests/helpers/sync-relay";
import { SyncDevicesMomentToast } from "@/components/SyncDevicesMomentToast";
import { RECOVERY_KIT_KV_KEY } from "@/platform/sync/recovery-kit";
import { encodeRecoveryKey } from "@/platform/sync/recovery-key";
import { syncNow } from "@/platform/sync/sync-scheduler";
import { AccountPanel } from "./AccountPanel";

let app: AppDom;
let relay: TestRelay;
let device: SyncDevice;

beforeEach(async () => {
  app = await installAppDom();
  relay = installRelay();
  device = await installSyncDevice(app.native);
});
afterEach(async () => {
  relay.network.releaseHolds();
  await device?.stop();
  await app.cleanup();
  relay.restore();
});

const EMAIL = "reader@example.com";
const PASSPHRASE = "correct horse battery";

/** The page as the settings dialog shows it, with the app's sync moment toasts. */
async function renderAccount() {
  await app.render(
    <>
      <AccountPanel />
      <SyncDevicesMomentToast />
    </>,
  );
}

/** Opens the connect dialog and waits until it has taken focus: typing starts after that. */
async function openConnect() {
  await app.user.click(await app.screen.findByRole("button", { name: "Connect account" }));
  const dialog = await app.screen.findByRole("dialog", { name: "Connect account" });
  await eventually(() => expect(dialog.contains(app.document.activeElement)).toBe(true));
  return dialog;
}

/** From the signed-out page to the passphrase field, by email. */
async function signInUpTo(secret: "passphrase" | "confirm" = "passphrase") {
  await openConnect();
  await app.user.click(app.screen.getByRole("button", { name: "Continue" }));
  await app.user.type(app.screen.getByRole("textbox", { name: "Email" }), EMAIL);
  await app.user.click(app.screen.getByRole("button", { name: "Send sign-in link" }));
  // The relay echoes the link's token in this deployment: it is filled in.
  const token = await app.screen.findByRole("textbox", { name: "Sign-in link or token" });
  expect((token as HTMLInputElement).value).not.toBe("");
  await app.user.click(app.screen.getByRole("button", { name: "Continue" }));
  // Which account opened, before any secret is asked for.
  await app.screen.findByText(EMAIL);
  expect(app.screen.queryByLabelText("Encryption passphrase")).toBeNull();
  if (secret === "confirm") return;
  await app.user.click(app.screen.getByRole("button", { name: "Continue" }));
  await app.screen.findByLabelText("Encryption passphrase");
}

async function typeSecretAndConnect(label: "Encryption passphrase" | "Recovery key", value: string) {
  const field = app.screen.getByLabelText(label);
  await app.user.clear(field);
  await app.user.type(field, value);
  await app.user.click(app.screen.getByRole("button", { name: "Connect" }));
}

/** Another device of the account that set the passphrase first. */
async function firstDevice(): Promise<Peer> {
  const peer = await relay.peer(EMAIL, "Reader's iPhone");
  await peer.publishKeys(PASSPHRASE);
  return peer;
}

/** This device, signed in to `peer`'s account at an earlier launch, booted now. */
async function bootSignedIn(peer: Peer) {
  const own = await relay.peer(EMAIL, "Reader's MacBook Pro");
  await device.signedInAs(peer, own.session);
  await device.boot();
  return own;
}

test("a first device signs in by email, chooses the passphrase and lands on its account", async () => {
  await device.boot();
  await renderAccount();
  await signInUpTo();
  await typeSecretAndConnect("Encryption passphrase", PASSPHRASE);

  // It set the passphrase: the recovery kit comes next, then the account.
  await app.screen.findByRole("heading", { name: "Save your recovery kit" }, { timeout: 5_000 });
  await app.user.click(app.screen.getByRole("button", { name: "Later" }));

  expect(await app.screen.findByText("Signed in on this device", undefined, { timeout: 3_000 })).toBeDefined();
  expect(app.screen.getByText(EMAIL)).toBeDefined();
  expect(app.screen.getByText("Free plan")).toBeDefined();
  // Its own device list holds it, named as this computer names itself.
  const devices = await app.screen.findByRole("list", { name: /devices/i });
  expect(app.within(devices).getByRole("listitem", { name: "Reader's MacBook Pro" })).toBeDefined();
  expect(device.profile).toMatchObject({ syncEnabled: true, encryptionKeyRef: "sync.master-key" });
  // The relay now holds the account's key material this device minted.
  const verify = await relay.peer(EMAIL);
  expect(await verify.devices()).toHaveLength(2);
}, 15_000);

test("a second device joins with the passphrase, receives the library and hears it is on two devices", async () => {
  const peer = await firstDevice();
  await peer.push([
    {
      id: "evt-shelf",
      type: "shelf.created",
      hlc: { wallMs: 1_755_000_000_000, counter: 0, deviceId: "device-phone" },
      payload: { shelfId: "shelf-1", name: "To read" },
    },
  ]);
  await device.boot();
  await renderAccount();
  await signInUpTo();

  // A typo first: refused on the field, nothing kept.
  await typeSecretAndConnect("Encryption passphrase", "correct horse battary");
  expect(await app.screen.findByText("That passphrase doesn't match this account.")).toBeDefined();
  expect(device.profile.syncEnabled).toBe(false);
  expect(device.secrets.has("sync.master-key")).toBe(false);

  await typeSecretAndConnect("Encryption passphrase", PASSPHRASE);

  // Joining an account that has a passphrase offers no kit: the dialog closes.
  await eventually(() => expect(app.screen.queryByRole("dialog", { name: "Connect account" })).toBeNull(), {
    timeout: 3_000,
  });
  expect(app.screen.queryByRole("heading", { name: "Save your recovery kit" })).toBeNull();
  await eventually(() => expect(device.applied.map((event) => event.id)).toEqual(["evt-shelf"]), { timeout: 3_000 });
  expect(await app.screen.findByText("Your library is now on 2 devices.", undefined, { timeout: 3_000 })).toBeDefined();
}, 15_000);

test("a device joins with the recovery key in place of the passphrase, and a key from another account is refused", async () => {
  const peer = await firstDevice();
  const other = await relay.peer("someone-else@example.com");
  const otherKey = await other.publishKeys("another passphrase entirely");
  await device.boot();
  await renderAccount();
  await signInUpTo();
  await app.user.click(app.screen.getByRole("button", { name: "Use recovery key instead" }));

  await typeSecretAndConnect("Recovery key", encodeRecoveryKey(otherKey));
  expect(await app.screen.findByText("That recovery key belongs to a different account.")).toBeDefined();
  expect(device.profile.syncEnabled).toBe(false);

  // Typed by hand: lower case, spaces in place of dashes.
  await typeSecretAndConnect("Recovery key", encodeRecoveryKey(peer.masterKey!).toLowerCase().replaceAll("-", " "));

  await eventually(() => expect(device.profile.syncEnabled).toBe(true), { timeout: 3_000 });
  expect(device.profile.remoteAccountId).toBe(peer.accountId);
}, 15_000);

test("an account with no passphrase yet asks this device to choose one, with no recovery key to offer", async () => {
  await device.boot();
  await renderAccount();
  await signInUpTo("confirm");
  // The account is fresh: the page says the passphrase is chosen here.
  expect(app.screen.getByText(/This account has no encryption passphrase yet/)).toBeDefined();
  await app.user.click(app.screen.getByRole("button", { name: "Continue" }));

  await app.screen.findByLabelText("Encryption passphrase");
  expect(app.screen.getByText(/Choose one you'll remember/)).toBeDefined();
  // No device has set a passphrase, so no recovery key exists to type.
  expect(app.screen.queryByRole("button", { name: "Use recovery key instead" })).toBeNull();
  // Too short to protect a library: said on the field, nothing sent.
  await typeSecretAndConnect("Encryption passphrase", "short");
  expect(await app.screen.findByText("Use at least 8 characters.")).toBeDefined();
  expect(relay.network.exchanges({ method: "POST", path: "/v1/account/keys" })).toEqual([]);
}, 15_000);

test("signing out on this device keeps the library and ends the session on the relay", async () => {
  const peer = await firstDevice();
  await bootSignedIn(peer);
  await renderAccount();
  await app.screen.findByText("Signed in on this device", undefined, { timeout: 3_000 });

  await app.user.click(app.screen.getByRole("button", { name: "Sign out" }));
  const confirm = await app.screen.findByRole("dialog", { name: "Sign out on this device?" });
  await app.user.click(app.within(confirm).getByRole("button", { name: "Sign out" }));

  await app.screen.findByRole("button", { name: "Connect account" });
  expect(device.profile).toMatchObject({ syncEnabled: false, remoteAccountId: null });
  expect(device.secrets.has("sync.session")).toBe(false);
  expect(device.secrets.has("sync.master-key")).toBe(false);
  // The library stays: nothing on this device was deleted or wiped.
  const destructive = app.native.calls.filter(({ command }) => /wipe|delete_book|library_remove|purge/.test(command));
  expect(destructive).toEqual([]);
  // The relay no longer honours the session.
  expect((await peer.devices()).map((entry) => entry.name)).toEqual(["Reader's iPhone"]);
}, 15_000);

test("a device signed out from another device says so, and signing in again resumes syncing", async () => {
  const peer = await firstDevice();
  await bootSignedIn(peer);
  await renderAccount();
  await app.screen.findByText("Signed in on this device", undefined, { timeout: 3_000 });
  const mac = (await peer.devices()).find((entry) => entry.name === "Reader's MacBook Pro")!;

  await peer.signOut(mac.id);
  // The next cycle finds out (a doorbell ring, focus or the interval).
  await syncNow().catch(() => undefined);

  expect(
    await app.screen.findByText(
      "This device was signed out, so syncing is paused. Sign in again to pick up where it stopped — everything here is safe.",
    ),
  ).toBeDefined();
  // A rejected session cannot list devices; the list steps aside.
  expect(app.screen.queryByRole("list", { name: /devices/i })).toBeNull();

  await app.user.click(app.screen.getByRole("button", { name: "Sign in again" }));
  // Re-signing in skips the introduction.
  await app.screen.findByRole("textbox", { name: "Email" });
  // The dialog takes focus once it has entered; typing starts after that.
  const dialog = app.screen.getByRole("dialog", { name: "Connect account" });
  await eventually(() => expect(dialog.contains(app.document.activeElement)).toBe(true));
  await app.user.type(app.screen.getByRole("textbox", { name: "Email" }), EMAIL);
  await app.user.click(app.screen.getByRole("button", { name: "Send sign-in link" }));
  await app.screen.findByRole("textbox", { name: "Sign-in link or token" });
  await app.user.click(app.screen.getByRole("button", { name: "Continue" }));
  await app.within(dialog).findByText(EMAIL);
  await app.user.click(app.screen.getByRole("button", { name: "Continue" }));
  await app.screen.findByLabelText("Encryption passphrase");
  await typeSecretAndConnect("Encryption passphrase", PASSPHRASE);

  expect(await app.screen.findByText("Signed in on this device", undefined, { timeout: 5_000 })).toBeDefined();
  await settle();
  expect(new Set((await peer.devices()).map((entry) => entry.name))).toEqual(
    new Set(["Reader's MacBook Pro", "Reader's iPhone"]),
  );
}, 20_000);

test("an account the relay fails to read says why instead of waiting to be back online", async () => {
  const peer = await firstDevice();
  const restore = relay.network.inject(
    { method: "GET", path: "/v1/account" },
    { kind: "status", status: 503, error: "maintenance" },
  );
  await bootSignedIn(peer);
  await renderAccount();

  expect(
    await app.screen.findByText("The sync server is temporarily unavailable. It will retry automatically."),
  ).toBeDefined();
  expect(app.screen.queryByText("Your plan and usage will show when you're back online.")).toBeNull();
  expect(app.screen.queryByText("Free plan")).toBeNull();

  // Retrying is offered (a server outage passes), and reads the plan once it is back.
  restore();
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  expect(await app.screen.findByText("Free plan")).toBeDefined();
}, 15_000);

test("a device offline says its plan shows once it is back, and shows it when the network returns", async () => {
  const peer = await firstDevice();
  await bootSignedIn(peer);
  const restore = relay.network.inject({ path: "/v1/" }, { kind: "drop" });
  await renderAccount();

  expect(await app.screen.findByText("Your plan and usage will show when you're back online.")).toBeDefined();
  restore();
  await act(async () => void app.window.dispatchEvent(new app.window.Event("online")));
  expect(await app.screen.findByText("Free plan")).toBeDefined();
}, 15_000);

/** The destructive toast a refused connect shows, once it is up. */
async function connectRefusedToast() {
  const toast = await app.screen.findByRole("status");
  return toast.textContent ?? "";
}

test("a first device whose passphrase the relay cannot store right now is told the server is down, not to check its connection", async () => {
  await device.boot();
  await renderAccount();
  await signInUpTo();
  relay.network.inject(
    { method: "POST", path: "/v1/account/keys" },
    { kind: "status", status: 503, error: "maintenance" },
  );

  await typeSecretAndConnect("Encryption passphrase", PASSPHRASE);

  const toast = await connectRefusedToast();
  expect(toast).toContain("the sync server is temporarily unavailable");
  expect(toast).not.toContain("Check your internet connection");
  // Nothing was kept; the passphrase step stays for another try.
  expect(device.profile.syncEnabled).toBe(false);
  expect(app.screen.getByRole("button", { name: "Connect" })).toBeDefined();
}, 15_000);

test("a connect refused for too many requests says to wait", async () => {
  await device.boot();
  await renderAccount();
  await signInUpTo();
  relay.network.inject(
    { method: "POST", path: "/v1/account/keys" },
    { kind: "status", status: 429, code: "relay/rate-limited", error: "slow down", retryAfterSeconds: 60 },
  );

  await typeSecretAndConnect("Encryption passphrase", PASSPHRASE);

  const toast = await connectRefusedToast();
  expect(toast).toContain("Wait a few minutes, then try again.");
  expect(toast).not.toContain("Check your internet connection");
}, 15_000);

test("a connect that cannot reach the sync server says to check the connection", async () => {
  await device.boot();
  await renderAccount();
  await signInUpTo();
  relay.network.inject({ path: "/v1/" }, { kind: "drop" });

  await typeSecretAndConnect("Encryption passphrase", PASSPHRASE);

  expect(await connectRefusedToast()).toContain("Couldn't connect. Check your internet connection and try again.");
}, 15_000);

test("a sign-in token the sync server is down for is kept, and the server is named as the cause", async () => {
  await device.boot();
  await renderAccount();
  await openConnect();
  await app.user.click(app.screen.getByRole("button", { name: "Continue" }));
  await app.user.type(app.screen.getByRole("textbox", { name: "Email" }), EMAIL);
  await app.user.click(app.screen.getByRole("button", { name: "Send sign-in link" }));
  const token = (await app.screen.findByRole("textbox", { name: "Sign-in link or token" })) as HTMLInputElement;
  const issued = token.value;
  const restore = relay.network.inject(
    { method: "POST", path: "/v1/auth/verify" },
    { kind: "status", status: 503, error: "maintenance" },
  );

  await app.user.click(app.screen.getByRole("button", { name: "Continue" }));

  expect(
    await app.screen.findByText(
      "The sync server is temporarily unavailable. Try again in a moment — the token has been kept below.",
    ),
  ).toBeDefined();
  expect((app.screen.getByRole("textbox", { name: "Sign-in link or token" }) as HTMLInputElement).value).toBe(issued);

  // The kept token still works once the server is back.
  restore();
  await app.user.click(app.screen.getByRole("button", { name: "Continue" }));
  expect(await app.screen.findByText(EMAIL)).toBeDefined();
}, 15_000);

test("signing another device out from the list ends its session on the relay", async () => {
  const peer = await firstDevice();
  await bootSignedIn(peer);
  await renderAccount();
  const devices = await app.screen.findByRole("list", { name: "Signed-in devices" }, { timeout: 3_000 });
  expect(app.within(devices).getByRole("listitem", { name: "Reader's iPhone" })).toBeDefined();

  await app.user.click(app.screen.getByRole("button", { name: "Sign out Reader's iPhone" }));
  const confirm = await app.screen.findByRole("dialog", { name: "Sign out Reader's iPhone?" });
  await app.user.click(app.within(confirm).getByRole("button", { name: "Sign out" }));

  await eventually(() => expect(app.within(devices).queryByRole("listitem", { name: "Reader's iPhone" })).toBeNull());
  // The phone's next request is turned away: it is signed out.
  await expect(peer.devices()).rejects.toThrow(/401/);
}, 15_000);

test("a device sign-out the sync server is down for says so and keeps the device listed", async () => {
  const peer = await firstDevice();
  await bootSignedIn(peer);
  await renderAccount();
  const devices = await app.screen.findByRole("list", { name: "Signed-in devices" }, { timeout: 3_000 });
  relay.network.inject(
    { method: "DELETE", path: "/v1/devices/" },
    { kind: "status", status: 502, error: "bad gateway" },
  );

  await app.user.click(app.screen.getByRole("button", { name: "Sign out Reader's iPhone" }));
  const confirm = await app.screen.findByRole("dialog", { name: "Sign out Reader's iPhone?" });
  await app.user.click(app.within(confirm).getByRole("button", { name: "Sign out" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn't sign that device out.");
  expect(toast.textContent).toContain("The sync server is temporarily unavailable.");
  expect(app.within(devices).getByRole("listitem", { name: "Reader's iPhone" })).toBeDefined();
  expect((await peer.devices()).length).toBe(2);
}, 15_000);

test("the recovery kit is saved from the account page and the page remembers it", async () => {
  const peer = await firstDevice();
  await bootSignedIn(peer);
  // Peers derive one key from one passphrase, so the kept record is stated.
  await seedLocalKV({ [RECOVERY_KIT_KV_KEY]: null });
  const saved = answerFileSave();
  await renderAccount();
  await app.screen.findByText("Signed in on this device", undefined, { timeout: 3_000 });

  await app.user.click(app.screen.getByRole("button", { name: "Save recovery kit…" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Recovery kit saved.");
  expect(app.native.callsTo("export_choose_target")).toEqual([
    { filename: expect.stringMatching(/\.txt$/), extension: "txt" },
  ]);
  expect(saved.text()).toContain(`Account: ${EMAIL}`);
  expect(saved.text()).toContain(`Recovery key: ${encodeRecoveryKey(peer.masterKey!)}`);
  expect(await app.screen.findByRole("button", { name: "Save again…" })).toBeDefined();
}, 15_000);

test("a recovery kit the disk refused is not marked saved", async () => {
  const peer = await firstDevice();
  await bootSignedIn(peer);
  await seedLocalKV({ [RECOVERY_KIT_KV_KEY]: null });
  answerFileSave();
  app.native.fail("resource_save", "fs/permission", "EACCES: permission denied");
  await renderAccount();
  await app.screen.findByText("Signed in on this device", undefined, { timeout: 3_000 });

  await app.user.click(app.screen.getByRole("button", { name: "Save recovery kit…" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).not.toContain("EACCES");
  expect(app.native.callsTo("resource_release")).toHaveLength(1);
  expect(app.screen.getByRole("button", { name: "Save recovery kit…" })).toBeDefined();
  expect(app.screen.getByText(/Not saved yet/)).toBeDefined();
}, 15_000);

/**
 * Answers the desktop save path a text export takes: the bytes go into a
 * native resource file in chunks, the reader picks a destination, and the
 * shell writes the resource there. `text()` is what reached the file.
 */
function answerFileSave() {
  let bytes = new Uint8Array(0);
  app.native
    .answer("resource_create", { id: "resource-1", size: 0 })
    .answer("resource_append", (chunk: unknown) => {
      const next = new Uint8Array(bytes.length + (chunk as Uint8Array).length);
      next.set(bytes);
      next.set(chunk as Uint8Array, bytes.length);
      bytes = next;
      return bytes.length;
    })
    .answer("resource_commit", null)
    .answer("export_choose_target", "export-target-1")
    .answer("resource_save", true)
    .answer("resource_release", null);
  return { text: () => new TextDecoder().decode(bytes) };
}
