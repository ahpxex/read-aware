/**
 * Syncing through the WebDAV Sync plugin as the desktop app runs it, end to
 * end within the web app: the plugin's settings page, its Sync group and
 * connect dialog, the connection hook, the scheduler, the sync engine and the
 * transport feed — over the plugin's own code in its sandbox Worker
 * (`startWebdavPlugin`), whose requests leave through the Tauri HTTP plugin
 * to a WebDAV server (`installWebdavServer`), and this device's store
 * (`installSyncDevice`). Nothing between the page and the server's HTTP is a
 * stand-in, so what a reader sees when the server refuses the password, is
 * out of reach or moved is what the app does.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import type { PlainEvent } from "@/platform/sync-envelope";
import { encodeRecoveryKey } from "@/platform/sync/recovery-key";
import { RUN_WAITS_MS } from "@/platform/sync/sync-run";
import { localKV } from "@/platform/local-store";
import { deletePluginSecret, deleteSecretAsync, setPluginSecret } from "@/platform/secret-store";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { installSyncDevice, type SyncDevice } from "@tests/helpers/sync-device";
import { installWebdavServer, type DavRoute, type WebdavServer } from "@tests/helpers/webdav-server";
import {
  seedWebdavSettings,
  startWebdavPlugin,
  WEBDAV_PLUGIN_ID,
  type WebdavPlugin,
} from "@tests/helpers/webdav-plugin";
import { AccountPanel } from "./AccountPanel";
import { PluginSettingsSectionPanel } from "./PluginSettingsSectionPanel";

const ORIGIN = "https://dav.example.com";
/** The folder the plugin stores everything under: the server URL plus its default folder. */
const ROOT = `${ORIGIN}/dav/ReadAware`;
const PASSWORD = "s3cret-app-password";

let app: AppDom;
let device: SyncDevice;
let server: WebdavServer;
let plugin: WebdavPlugin;
let limitWaits: LimitWaits;

type LimitWaits = {
  /** Waits for a request window to reopen that have not elapsed yet. */
  readonly pending: number;
  /** What they wait for passes: each runs, as its timer would. */
  elapse(): Promise<void>;
  restore(): void;
};

/**
 * The app's waits for a server that takes no more for now (`RUN_WAITS_MS`)
 * are held here rather than taking real minutes: the test lets them pass when
 * it says so. Every other timer of the page runs as usual.
 */
function holdLimitWaits(window: Window): LimitWaits {
  const held = new Map<number, () => void>();
  let next = 1_000_000;
  const setTimeout = window.setTimeout;
  const clearTimeout = window.clearTimeout;
  const timers = window as unknown as { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout };
  timers.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    if (timeout === undefined || !RUN_WAITS_MS.includes(timeout) || typeof handler !== "function")
      return setTimeout.call(window, handler, timeout, ...args);
    const id = next++;
    held.set(id, () => handler(...args));
    return id;
  }) as typeof setTimeout;
  timers.clearTimeout = ((id?: number) => {
    if (id !== undefined && held.delete(id)) return;
    clearTimeout.call(window, id);
  }) as typeof clearTimeout;
  return {
    get pending() {
      return held.size;
    },
    async elapse() {
      const due = [...held.values()];
      held.clear();
      await act(async () => {
        for (const run of due) run();
      });
    },
    restore() {
      timers.setTimeout = setTimeout;
      timers.clearTimeout = clearTimeout;
    },
  };
}

beforeEach(async () => {
  app = await installAppDom();
  limitWaits = holdLimitWaits(app.window as unknown as Window);
  device = await installSyncDevice(app.native);
  server = installWebdavServer(app.native, { origin: ORIGIN, username: "reader", password: PASSWORD });
  await seedWebdavSettings({ serverUrl: `${ORIGIN}/dav`, username: "reader" });
  await setPluginSecret(WEBDAV_PLUGIN_ID, "password", PASSWORD);
  plugin = await startWebdavPlugin(app.native);
  // What a pull reloads once events arrive: the reading time and the
  // roaming preferences those events would change, none here. The plugin's
  // settings roam, and were seeded with no event: the first refresh after a
  // pull publishes them (`commit_events`).
  app.native
    .answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] })
    .answer("preferences_load_all", [])
    .answer("commit_events", ({ events }: { events: unknown[] }) => ({
      appended: events.length,
      applied: events.length,
    }));
  await device.boot();
});
afterEach(async () => {
  await device?.stop();
  await plugin?.release();
  // The secret and KV snapshots are process state: what this suite stored
  // there (the connection's credentials, the plugin's) leaves with it. The
  // page still shown follows, inside act.
  await act(async () => {
    await deleteSecretAsync("sync.session", "local");
    await deleteSecretAsync("sync.master-key", "local");
    await deletePluginSecret(WEBDAV_PLUGIN_ID, "password");
    await seedWebdavSettings(null);
  });
  limitWaits.restore();
  await app.cleanup();
});

const note = (id: string, deviceId: string, wallMs = Date.now()): PlainEvent => ({
  id,
  type: "highlight.created",
  hlc: { wallMs, counter: 0, deviceId },
  payload: { highlightId: id, bookId: "book-dune", text: "Fear is the mind-killer." },
});

/** The plugin's page, and its Sync group's connect dialog opened. */
async function openConnect() {
  // Rendering the page again keeps the one already shown, as React does.
  await app.render(<PluginSettingsSectionPanel plugin={plugin.installed} />);
  // Before a dialog is open, the Sync group's row holds the page's one Connect.
  await app.user.click(await app.screen.findByRole("button", { name: "Connect" }));
  const dialog = await app.screen.findByRole("dialog", { name: "Connect WebDAV" });
  // The dialog takes focus a frame after it opens; a reader starts typing
  // after that, not into a field the opening focus then leaves.
  await eventually(() => expect(dialog.contains(app.document.activeElement)).toBe(true));
  return dialog;
}

/** Types the secret into the open dialog's field and connects. */
async function connectWith(label: "Encryption passphrase" | "Recovery key", value: string) {
  const dialog = await app.screen.findByRole("dialog", { name: "Connect WebDAV" });
  await app.user.type(await app.within(dialog).findByLabelText(label), value);
  await app.user.click(app.within(dialog).getByRole("button", { name: "Connect" }));
}

test("a device connects to an empty folder, chooses the passphrase and is offered the recovery kit", async () => {
  const dialog = await openConnect();
  await app.within(dialog).findByText(/holds no synced data yet/);
  await connectWith("Encryption passphrase", "correct horse battery");

  await app.screen.findByRole("heading", { name: "Save your recovery kit" });
  // The folder now holds the key material every later device opens.
  expect(server.files.has("dav/ReadAware/meta/keys")).toBe(true);
  expect(device.profile.remoteAccountId).toContain("reader@dav.example.com/dav/ReadAware");
  await app.user.click(app.screen.getByRole("button", { name: "Later" }));

  expect(app.screen.getByText("WebDAV · reader@dav.example.com/dav/ReadAware")).toBeDefined();
  // Connecting asks for the first sync itself: it has run.
  await app.screen.findByText(/Last synced .* · Syncs only when you press Sync now/);
});

test("joining a folder another device set up: a wrong passphrase is refused on the field, the right one brings that device's notes", async () => {
  const phone = server.peer("device-phone", ROOT);
  await phone.publishKeys("correct horse battery");
  await phone.push([note("note-from-phone", "device-phone")]);
  const dialog = await openConnect();
  await app.within(dialog).findByText(/already holds encrypted data/);
  // A device joining never offers the kit, which the first device keeps.

  await connectWith("Encryption passphrase", "wrong horse battery");
  expect(await app.within(dialog).findByText("That passphrase doesn’t match this server’s data.")).toBeDefined();
  expect(device.profile.syncEnabled).toBe(false);

  const field = app.within(dialog).getByLabelText("Encryption passphrase");
  await app.user.clear(field);
  await connectWith("Encryption passphrase", "correct horse battery");

  await eventually(() => expect(device.applied.map((event) => event.id)).toContain("note-from-phone"));
  expect(app.screen.queryByRole("heading", { name: "Save your recovery kit" })).toBeNull();
  await app.screen.findByText(/Last synced .* · Syncs only when you press Sync now/);
});

test("the recovery key opens a folder in place of the passphrase; another folder's key is refused", async () => {
  const phone = server.peer("device-phone", ROOT);
  const key = await phone.publishKeys("correct horse battery");
  await phone.push([note("note-from-phone", "device-phone")]);
  const dialog = await openConnect();
  await app.user.click(await app.within(dialog).findByRole("button", { name: "Use recovery key instead" }));

  const otherKey = new Uint8Array(32).fill(7);
  await connectWith("Recovery key", encodeRecoveryKey(otherKey));
  expect(
    await app.within(dialog).findByText("That recovery key doesn’t belong to the synced data on this server."),
  ).toBeDefined();

  await app.user.clear(app.within(dialog).getByLabelText("Recovery key"));
  await connectWith("Recovery key", encodeRecoveryKey(key));
  await eventually(() => expect(device.applied.map((event) => event.id)).toContain("note-from-phone"));
});

test("the folder emptied after it was checked: the recovery key has nothing to open, and the dialog asks for the passphrase to set", async () => {
  const phone = server.peer("device-phone", ROOT);
  const key = await phone.publishKeys("correct horse battery");
  const dialog = await openConnect();
  await app.within(dialog).findByText(/already holds encrypted data/);
  await app.user.click(app.within(dialog).getByRole("button", { name: "Use recovery key instead" }));
  // The folder's synced data is cleared on the server while the dialog is open.
  server.files.delete("dav/ReadAware/meta/keys");

  await connectWith("Recovery key", encodeRecoveryKey(key));

  expect(
    await app
      .within(dialog)
      .findByText(
        "This server’s folder no longer holds any synced data, so there’s nothing for a recovery key to open. Choose a passphrase to start syncing it from this device.",
      ),
  ).toBeDefined();
  expect(app.within(dialog).queryByLabelText("Recovery key")).toBeNull();
  expect(app.within(dialog).queryByRole("button", { name: "Use recovery key instead" })).toBeNull();
  expect(device.profile.syncEnabled).toBe(false);

  await connectWith("Encryption passphrase", "a new passphrase here");
  await app.screen.findByRole("heading", { name: "Save your recovery kit" });
  expect(server.files.has("dav/ReadAware/meta/keys")).toBe(true);
});

/** Batch files in `folder` written by this device: under its id, which is not the phone's. */
const batchFilesOfThisDevice = (folder: string) =>
  [...server.files.keys()].filter(
    (path) => path.startsWith(`${folder}/events/`) && !path.startsWith(`${folder}/events/device-phone/`),
  );

/** Connects as a later device of a folder `phone` set up, and waits for the first sync. */
async function connected() {
  const phone = server.peer("device-phone", ROOT);
  await phone.publishKeys("correct horse battery");
  await openConnect();
  await connectWith("Encryption passphrase", "correct horse battery");
  await app.screen.findByText(/Last synced .* · Syncs only when you press Sync now/);
  return phone;
}

test("Sync now sends this device's notes to the folder and brings the others'", async () => {
  const phone = await connected();
  device.queue(note("note-from-mac", "device-test"));
  await phone.push([note("note-from-phone", "device-phone")]);

  await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));

  await eventually(() => {
    expect(device.pushed.has("note-from-mac")).toBe(true);
    expect(device.applied.map((event) => event.id)).toContain("note-from-phone");
  });
  expect(batchFilesOfThisDevice("dav/ReadAware")).not.toEqual([]);
  await app.screen.findByRole("button", { name: "Sync now" });
});

test("disconnecting stops syncing and keeps the library on this device and on the server", async () => {
  await connected();
  const before = app.native.calls.length;

  await app.user.click(app.screen.getByRole("button", { name: "Disconnect" }));
  const confirm = await app.screen.findByRole("dialog", { name: "Disconnect sync?" });
  await app.user.click(app.within(confirm).getByRole("button", { name: "Disconnect" }));

  await app.screen.findByRole("button", { name: "Connect" });
  expect(device.profile.syncEnabled).toBe(false);
  expect(device.secrets.has("sync.master-key")).toBe(false);
  // Nothing in the library was written: only the connection was forgotten.
  const commands = new Set(app.native.calls.slice(before).map((call) => call.command));
  expect([...commands].filter((command) => !/^(sync_profile_|secret_|delete_kv$)/.test(command))).toEqual([]);
  // The folder keeps what was synced to it, for the other devices.
  expect(server.files.has("dav/ReadAware/meta/keys")).toBe(true);
});

/** A failed action's toast saying `copy` (the destructive toast's title is "Error"). */
async function toastSaying(copy: string) {
  await eventually(() =>
    expect(
      app.screen
        .getAllByRole("status")
        .some((toast) => toast.textContent?.startsWith("Error") && toast.textContent.includes(copy)),
    ).toBe(true),
  );
}

/** `copy` on the Sync group's Status row, which outlives the toast. */
function statusRowSays(copy: string) {
  // The row has no role of its own: what is left once the toasts are set aside.
  return app.screen.getAllByText(copy).some((element) => !element.closest('[role="status"]'));
}

const UNAUTHORIZED = "The sync server didn’t accept the username or password. Check them in the plugin’s settings.";
const SERVER_DOWN = "The sync server is temporarily unavailable. Press Sync now to try again.";
const MISMATCH = "The sync plugin’s server settings changed after connecting. Reconnect to adopt the new server.";

/** Edits one of the plugin's settings fields, which saves as the field is left. */
async function editSetting(field: HTMLElement, value: string) {
  await app.user.clear(field);
  await app.user.type(field, value);
  await app.user.tab();
}

test("a password the server refuses when connecting: the dialog names it and leads back to the settings, not to a Try again that can't help", async () => {
  server.changePassword("rotated-app-password");
  const dialog = await openConnect();
  await app.within(dialog).findByText(UNAUTHORIZED);
  expect(app.within(dialog).queryByRole("button", { name: "Try again" })).toBeNull();

  await app.user.click(app.within(dialog).getByRole("button", { name: "Back" }));
  await eventually(() => expect(app.screen.queryByRole("dialog", { name: "Connect WebDAV" })).toBeNull());
  await editSetting(app.screen.getByLabelText("Password"), "rotated-app-password");

  const again = await openConnect();
  await app.within(again).findByText(/holds no synced data yet/);
  await connectWith("Encryption passphrase", "correct horse battery");
  await app.screen.findByRole("heading", { name: "Save your recovery kit" });
});

test("a server out of reach when connecting: the dialog says to try again, and Try again goes on once it answers", async () => {
  server.outage("unreachable");
  const dialog = await openConnect();
  await app.within(dialog).findByText("Can’t reach the sync server. Check the connection, then try again.");
  expect(app.within(dialog).queryByText(/Sync now/)).toBeNull();

  server.outage(null);
  await app.user.click(app.within(dialog).getByRole("button", { name: "Try again" }));
  await app.within(dialog).findByText(/holds no synced data yet/);
});

test("a server down when connecting: the dialog says to try again in a moment", async () => {
  server.outage(503);
  const dialog = await openConnect();
  await app.within(dialog).findByText("The sync server is temporarily unavailable. Try again in a moment.");
  expect(app.within(dialog).getByRole("button", { name: "Try again" })).toBeDefined();
});

test("the server lost between the check and Connect: the toast says to try again, and Connect then connects", async () => {
  const phone = server.peer("device-phone", ROOT);
  await phone.publishKeys("correct horse battery");
  const dialog = await openConnect();
  await app.within(dialog).findByText(/already holds encrypted data/);
  server.outage("unreachable");

  await connectWith("Encryption passphrase", "correct horse battery");
  await toastSaying("Can’t reach the sync server. Check the connection, then try again.");
  expect(device.profile.syncEnabled).toBe(false);

  // The dialog keeps what was typed: Connect again once the server answers.
  server.outage(null);
  await app.user.click(app.within(dialog).getByRole("button", { name: "Connect" }));
  await app.screen.findByText(/Last synced .* · Syncs only when you press Sync now/);
});

test("the password changed on the server after connecting: Sync now names the credentials, and works again once the settings hold the new one", async () => {
  await connected();
  server.changePassword("rotated-app-password");

  await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));
  await toastSaying(UNAUTHORIZED);
  expect(statusRowSays(UNAUTHORIZED)).toBe(true);
  // Pressing it again would be refused the same way: it is not offered.
  expect(app.screen.queryByRole("button", { name: "Sync now" })).toBeNull();

  // The corrective action is in the same page: the plugin's Password field.
  // Once the settings change, the failure no longer describes them.
  await editSetting(app.screen.getByLabelText("Password"), "rotated-app-password");
  device.queue(note("note-after-fix", "device-test"));
  await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));

  await eventually(() => expect(device.pushed.has("note-after-fix")).toBe(true));
  await app.screen.findByText(/Last synced .* · Syncs only when you press Sync now/);
  expect(statusRowSays(UNAUTHORIZED)).toBe(false);
});

test("the server down during Sync now: the status says to press Sync now again, which then syncs", async () => {
  await connected();
  server.outage(503);
  device.queue(note("note-from-mac", "device-test"));

  await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));
  await toastSaying(SERVER_DOWN);
  expect(statusRowSays(SERVER_DOWN)).toBe(true);
  expect(device.pushed.has("note-from-mac")).toBe(false);

  server.outage(null);
  await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));
  await eventually(() => expect(device.pushed.has("note-from-mac")).toBe(true));
  await app.screen.findByText(/Last synced .* · Syncs only when you press Sync now/);
});

test("the folder changed after connecting: nothing syncs to the new one until the reader reconnects to it", async () => {
  await connected();
  await editSetting(app.screen.getByRole("textbox", { name: "Folder" }), "Elsewhere");
  device.queue(note("note-from-mac", "device-test"));

  await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));
  await toastSaying(MISMATCH);
  expect(statusRowSays(MISMATCH)).toBe(true);
  // Syncing again can't pass until the reader reconnects: it is not offered.
  expect(app.screen.queryByRole("button", { name: "Sync now" })).toBeNull();
  // This device's notes went nowhere: not to the old folder, not to the new one.
  expect(device.pushed.has("note-from-mac")).toBe(false);
  expect([...server.files.keys()].filter((path) => path.startsWith("dav/Elsewhere/"))).toEqual([]);

  // Reconnecting adopts the new folder, which is empty: this device sets it up.
  await app.user.click(app.screen.getByRole("button", { name: "Disconnect" }));
  const confirm = await app.screen.findByRole("dialog", { name: "Disconnect sync?" });
  await app.user.click(app.within(confirm).getByRole("button", { name: "Disconnect" }));
  await app.user.click(await app.screen.findByRole("button", { name: "Connect" }));
  const dialog = await app.screen.findByRole("dialog", { name: "Connect WebDAV" });
  await app.within(dialog).findByText(/holds no synced data yet/);
  await eventually(() => expect(dialog.contains(app.document.activeElement)).toBe(true));
  await connectWith("Encryption passphrase", "correct horse battery");
  await app.screen.findByRole("heading", { name: "Save your recovery kit" });
  await app.user.click(app.screen.getByRole("button", { name: "Later" }));

  expect(app.screen.getByText("WebDAV · reader@dav.example.com/dav/Elsewhere")).toBeDefined();
  await eventually(() => expect(device.pushed.has("note-from-mac")).toBe(true));
  expect(batchFilesOfThisDevice("dav/Elsewhere")).not.toEqual([]);
  await app.screen.findByText(/Last synced .* · Syncs only when you press Sync now/);
});

test("the plugin turned off: its page loses the Sync group, the Account page offers the disconnect, and turned back on it syncs again", async () => {
  await connected();
  await plugin.stop();

  await eventually(() => expect(app.screen.queryByRole("button", { name: "Sync now" })).toBeNull());
  await app.render(<AccountPanel />);
  await app.screen.findByText(
    "Your library was syncing through the webdav-sync plugin, which is turned off or removed. Turn it back on in Plugins, or disconnect here to sync another way.",
  );
  expect(app.screen.getByRole("button", { name: "Disconnect" })).toBeDefined();
  // The connection stays: turning the plugin back on resumes it.
  expect(device.profile.syncEnabled).toBe(true);

  await plugin.start();
  await app.render(<PluginSettingsSectionPanel plugin={plugin.installed} />);
  device.queue(note("note-from-mac", "device-test"));
  await app.user.click(await app.screen.findByRole("button", { name: "Sync now" }));
  await eventually(() => expect(device.pushed.has("note-from-mac")).toBe(true));
});

test("the plugin turned off: disconnecting on the Account page keeps the library", async () => {
  await connected();
  await plugin.stop();
  await app.render(<AccountPanel />);
  const before = app.native.calls.length;

  await app.user.click(await app.screen.findByRole("button", { name: "Disconnect" }));
  const confirm = await app.screen.findByRole("dialog", { name: "Disconnect sync?" });
  await app.user.click(app.within(confirm).getByRole("button", { name: "Disconnect" }));

  await eventually(() => expect(device.profile.syncEnabled).toBe(false));
  const commands = new Set(app.native.calls.slice(before).map((call) => call.command));
  expect([...commands].filter((command) => !/^(sync_profile_|secret_|delete_kv$)/.test(command))).toEqual([]);
});

const RATE_LIMITED = "The sync server is limiting requests. Wait a moment, then press Sync now.";

/** A folder whose other device synced `batches` times: one batch file each. */
async function folderWithHistory(batches: number) {
  const phone = server.peer("device-phone", ROOT);
  await phone.publishKeys("correct horse battery");
  for (let index = 0; index < batches; index += 1)
    await phone.push([note(`note-${index}`, "device-phone", 1_000 + index)]);
  return phone;
}

test("the server refusing an upload as too large: the status names the server's limit, not a plan, and the book says it stays here", async () => {
  await connected();
  // The server's body-size limit, which a file passes: files are written to
  // staging/ and moved into place, so the refusal meets that first PUT.
  const refusesBodies = (route: DavRoute) => route.method === "PUT" && route.path.includes("/staging/");
  server.network.inject(refusesBodies, { kind: "status", status: 413 });
  app.native.answer("sync_book_backlog", [
    {
      bookId: "book-atlas",
      title: "The Atlas",
      byteSize: 40 * 1024 * 1024,
      pushState: "rejected",
      lastError: "sync/file-too-large",
      localBytes: true,
    },
  ]);
  // A note too long to travel inline sends its body ahead as a file.
  device.queue({
    ...note("long-note", "device-test"),
    payload: { highlightId: "long-note", bookId: "book-dune", text: "Fear. ".repeat(20_000) },
  });

  await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));

  const tooLarge =
    "A file is larger than the sync server accepts. It stays on this device, and everything else keeps syncing.";
  await eventually(() => expect(statusRowSays(tooLarge)).toBe(true));
  expect(app.screen.queryByText(/your plan/)).toBeNull();
  expect(app.screen.getByText(/Larger than the sync server accepts — stays on this device/)).toBeDefined();
  expect(server.network.log.some((exchange) => refusesBodies(exchange) && exchange.outcome === "status")).toBe(true);
});

test("the server limiting requests from the start: the status says to wait, not that the server is out of reach", async () => {
  await connected();
  server.outage(429);
  device.queue(note("note-from-mac", "device-test"));

  await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));
  await eventually(() => expect(statusRowSays(RATE_LIMITED)).toBe(true));
  expect(app.screen.queryByText(/Can’t reach the sync server/)).toBeNull();
  // Refused before anything moved: the sync stops here, and the reader decides
  // when to ask again.
  expect(limitWaits.pending).toBe(0);
});

/** The server answers the next `count` reads of batches, then refuses every request with `status`. */
function serverTiresAfter(count: number, status: number) {
  let left = count;
  server.network.inject(
    (route) => {
      if (route.method === "GET" && route.path.includes("/events/")) left -= 1;
      return left < 0;
    },
    { kind: "status", status },
  );
}

const WAITING = /^The server isn’t accepting more right now\. Sync resumes by itself at \d/;

test("a folder of any size is one Sync now's work: a plugin's requests per minute do not ration it", async () => {
  // Each batch file is one request; the host allows a plugin 120 a minute.
  await folderWithHistory(130);
  await openConnect();
  await connectWith("Encryption passphrase", "correct horse battery");

  await app.screen.findByText(/Last synced .* · Syncs only when you press Sync now/);
  expect(new Set(device.applied.map((event) => event.id)).size).toBe(130);
  expect(limitWaits.pending).toBe(0);
});

test.each([429, 503])(
  "a server that answers %i partway: the row says when the sync goes on, and it does by itself",
  async (status) => {
    const phone = await connected();
    for (let index = 0; index < 30; index += 1)
      await phone.push([note(`note-${index}`, "device-phone", 1_000 + index)]);
    // What a page of batches brought is kept once the page is whole.
    device.queue(note("note-from-mac", "device-test"));
    serverTiresAfter(0, status);

    await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));
    await eventually(() => expect(limitWaits.pending).toBe(1));
    expect(device.pushed.has("note-from-mac")).toBe(true);
    await app.screen.findByText(WAITING);
    // Waiting is not a failure, and nothing is asked of the reader.
    expect(app.screen.queryByText(RATE_LIMITED)).toBeNull();
    expect(app.screen.queryByText(SERVER_DOWN)).toBeNull();

    // Still refused when the wait is over: it waits again, longer.
    await limitWaits.elapse();
    await eventually(() => expect(limitWaits.pending).toBe(1));

    server.network.heal();
    await limitWaits.elapse();
    await app.screen.findByText(/Last synced .* · Syncs only when you press Sync now/);
    expect(device.applied.filter((event) => event.id.startsWith("note-")).length).toBe(30);
    expect(limitWaits.pending).toBe(0);
  },
);

test("Sync now during the wait goes on at once, in place of the wait", async () => {
  const phone = await connected();
  await phone.push([note("note-from-phone", "device-phone")]);
  device.queue(note("note-from-mac", "device-test"));
  serverTiresAfter(0, 503);
  await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));
  await app.screen.findByText(WAITING);

  server.network.heal();
  await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));
  await app.screen.findByText(/Last synced .* · Syncs only when you press Sync now/);
  expect(device.applied.map((event) => event.id)).toContain("note-from-phone");
  expect(limitWaits.pending).toBe(0);
});

test("disconnecting during the wait ends the sync with it", async () => {
  const phone = await connected();
  await phone.push([note("note-from-phone", "device-phone")]);
  device.queue(note("note-from-mac", "device-test"));
  serverTiresAfter(0, 503);
  await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));
  await app.screen.findByText(WAITING);

  await app.user.click(app.screen.getByRole("button", { name: "Disconnect" }));
  const confirm = await app.screen.findByRole("dialog", { name: "Disconnect sync?" });
  await app.user.click(app.within(confirm).getByRole("button", { name: "Disconnect" }));
  await app.screen.findByRole("button", { name: "Connect" });
  expect(limitWaits.pending).toBe(0);
});

const SETTINGS_KEY = "read-aware-plugin.webdav-sync.settings";

/**
 * The store's preference projection (`synced_preferences`), as the native
 * side keeps it from the log: each key's latest `preference.changed`.
 */
function preferenceProjection() {
  const latest = new Map<string, PlainEvent>();
  const order = (event: PlainEvent) => [event.hlc.wallMs, event.hlc.counter, event.hlc.deviceId] as const;
  for (const event of device.applied) {
    if (event.type !== "preference.changed") continue;
    const key = (event.payload as { key: string }).key;
    const held = latest.get(key);
    if (!held || order(event) > order(held)) latest.set(key, event);
  }
  return [...latest].map(([key, event]) => ({
    key,
    valueJson: JSON.stringify((event.payload as { value: unknown }).value),
  }));
}

/** The `preference.changed` events this device committed for the plugin's settings. */
function publishedSettings() {
  return app.native
    .callsTo("commit_events")
    .flatMap((args) => (args as { events: Array<{ type: string; payload: { key?: string } }> }).events)
    .filter((event) => event.type === "preference.changed" && event.payload.key === SETTINGS_KEY);
}

test("the server, username and folder stay on each device: another device's change does not move this one, and this one's is not sent", async () => {
  app.native.answer("preferences_load_all", () => preferenceProjection());
  const phone = await connected();
  // The phone moved its connection elsewhere, and published it as builds
  // before these settings were device-local did.
  await phone.push([
    {
      id: "pref-phone-1",
      type: "preference.changed",
      hlc: { wallMs: Date.now(), counter: 0, deviceId: "device-phone" },
      payload: {
        key: SETTINGS_KEY,
        value: { serverUrl: "https://other.example.com/dav", username: "phone-user", basePath: "Elsewhere" },
      },
    },
  ]);
  await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));
  await eventually(() => expect(device.applied.map((event) => event.id)).toContain("pref-phone-1"));
  await app.screen.findByText(/Last synced .* · Syncs only when you press Sync now/);

  // This device's connection is as it was, and still syncs with its folder.
  expect(JSON.parse(localKV.getItem(SETTINGS_KEY)!)).toEqual({ serverUrl: `${ORIGIN}/dav`, username: "reader" });
  expect((app.screen.getByLabelText("Server URL") as HTMLInputElement).value).toBe(`${ORIGIN}/dav`);
  expect((app.screen.getByLabelText("Username") as HTMLInputElement).value).toBe("reader");
  device.queue(note("note-after-phone-moved", "device-test"));
  await app.user.click(app.screen.getByRole("button", { name: "Sync now" }));
  await eventually(() => expect(device.pushed.has("note-after-phone-moved")).toBe(true));

  // Choosing another folder here changes it here only: nothing is sent for it.
  await editSetting(app.screen.getByLabelText("Folder"), "Mine");
  await eventually(() => expect(JSON.parse(localKV.getItem(SETTINGS_KEY)!).basePath).toBe("Mine"));
  expect(publishedSettings()).toEqual([]);
});

test("two devices reaching one server by different addresses keep their own and sync on, never told to reconnect to the other's", async () => {
  // A home server: this Mac reaches it on the LAN, the phone through its domain.
  const LAN = "http://192.168.1.20:8080";
  server = installWebdavServer(
    app.native,
    { origin: ORIGIN, username: "reader", password: PASSWORD },
    { alsoAt: [LAN] },
  );
  await seedWebdavSettings({ serverUrl: `${LAN}/dav`, username: "reader" });
  app.native.answer("preferences_load_all", () => preferenceProjection());
  const phone = await connected();
  // The phone's own connection, as builds before these settings stayed on
  // their device sent it to every device of the folder.
  await phone.push([
    {
      id: "pref-phone-domain",
      type: "preference.changed",
      hlc: { wallMs: Date.now(), counter: 0, deviceId: "device-phone" },
      payload: { key: SETTINGS_KEY, value: { serverUrl: `${ORIGIN}/dav`, username: "reader" } },
    },
  ]);

  // Cycle after cycle, both ways: the phone's address never moves this device's.
  for (let cycle = 0; cycle < 3; cycle++) {
    const id = `note-from-mac-${cycle}`;
    device.queue(note(id, "device-test"));
    await phone.push([note(`note-from-phone-${cycle}`, "device-phone")]);
    await app.user.click(await app.screen.findByRole("button", { name: "Sync now" }));
    await eventually(() => {
      expect(device.pushed.has(id)).toBe(true);
      expect(device.applied.map((event) => event.id)).toContain(`note-from-phone-${cycle}`);
    });
    await app.screen.findByText(/Last synced .* · Syncs only when you press Sync now/);
    expect(JSON.parse(localKV.getItem(SETTINGS_KEY)!)).toEqual({ serverUrl: `${LAN}/dav`, username: "reader" });
    expect(app.screen.queryByText(/Reconnect to adopt the new server/)).toBeNull();
  }
  expect(device.applied.map((event) => event.id)).toContain("pref-phone-domain");
  expect((app.screen.getByLabelText("Server URL") as HTMLInputElement).value).toBe(`${LAN}/dav`);
  // Nor does this device send its LAN address for the phone to adopt.
  expect(publishedSettings()).toEqual([]);
});
