/**
 * The WebDAV Sync plugin as a reader sets it up: its page in Settings, Sync
 * now there (WebDAV syncs only when asked), and connecting a device to a
 * server, directly or through a lane of the fault proxy.
 */
import { expect as assert } from "bun:test";
import { join } from "node:path";
import { type App, expect, type LaunchedApp, type Locator } from "@ahpx/understudy";
import { outbox } from "./faulty-sync";
import { REPO_ROOT } from "./readaware";
import { PASSPHRASE, SYNCED, syncHeading, syncNow as syncThrough, syncStatus } from "./sync";
import { closeSettings, installPluginFolder, openSettings } from "./ui";

export const USERNAME = "reader";
export const PASSWORD = "app-password";
/** The password after the reader changes it on the server. */
export const NEW_PASSWORD = "new-app-password";

/** Opens the WebDAV Sync plugin's page in Settings, where it is set up and synced. */
export async function openWebdavSettings(app: App): Promise<Locator> {
  const settings = await openSettings(app, "Plugins");
  await settings.getByRole("button", { name: /^WebDAV Sync/ }).click();
  await expect(settings.getByRole("heading", { name: "WebDAV Sync", level: 1 })).toBeVisible();
  return settings;
}

/** The plugin as `prepare` builds it. The marketplace distributes it; the app does not embed it. */
const WEBDAV_SYNC = join(REPO_ROOT, "plugins/webdav-sync/dist");

/** Installs the WebDAV Sync plugin on a device that does not have it. */
export async function installWebdav(app: LaunchedApp): Promise<void> {
  await installPluginFolder(app, WEBDAV_SYNC, "WebDAV Sync");
  await closeSettings(app);
}

/**
 * Imports `files` from the shelf and returns the plugin's page once it says
 * that each of them waits to be sent, with its cover. The page counts what
 * waits when it opens, so it is opened again until the import is over.
 */
export async function importUnsent(app: LaunchedApp, files: string[]): Promise<Locator> {
  await app.standIns.queue("dialog.open", files);
  await app.getByRole("button", { name: "Import", exact: true }).click();
  let page: Locator | undefined;
  await expect(async () => {
    if (page) await closeSettings(app);
    page = await openWebdavSettings(app);
    await expect(syncHeading(page)).toHaveText(`${files.length} books not uploaded yet`, { timeout: 2_000 });
    // The covers wait too, which the page does not count.
    assert((await outbox(app)).blobs).toBe(2 * files.length);
  }).toPass({ timeout: 90_000 });
  return page!;
}

/** Syncs through WebDAV until nothing waits to send; it syncs only when asked to. */
export const syncWebdav = (app: App) => syncThrough(app, openWebdavSettings);

/**
 * Points the WebDAV Sync plugin at the server (its `url`, the fake server's
 * or a proxy lane's in front of it) and connects through it, the way a reader
 * does: plugin settings, then Connect and the passphrase. The device that
 * sets the passphrase puts its recovery kit off for later.
 */
export async function connectWebdav(app: App, server: { url: string }, remote: "fresh" | "existing"): Promise<void> {
  const settings = await openWebdavSettings(app);
  const form = settings.getByRole("form");
  await form.getByRole("textbox", { name: "Server URL" }).fill(server.url);
  await form.getByRole("textbox", { name: "Username" }).fill(USERNAME);
  // The field stores the password when it loses focus, which the click on
  // Connect makes it do; the connection must wait for that save.
  await form.getByRole("textbox", { name: "Password" }).fill(PASSWORD);
  await settings.getByRole("button", { name: "Connect", exact: true }).click();
  const connect = app.getByRole("dialog", { name: "Connect WebDAV" });
  await expect(connect).toContainText(
    remote === "fresh"
      ? "This server holds no synced data yet — this device will set its encryption passphrase."
      : "This server already holds encrypted data. Enter the same passphrase that created it.",
  );
  const passphrase = connect.getByRole("textbox", { name: "Encryption passphrase" });
  if (remote === "existing") {
    await passphrase.fill("not the passphrase");
    await connect.getByRole("button", { name: "Connect" }).click();
    await expect(connect).toContainText("That passphrase doesn’t match this server’s data.");
  }
  await passphrase.fill(PASSPHRASE);
  await connect.getByRole("button", { name: "Connect" }).click();
  if (remote === "fresh") {
    // The device that chose the passphrase is offered its recovery kit.
    await expect(connect.getByRole("heading", { name: "Save your recovery kit" })).toBeVisible({ timeout: 30_000 });
    await connect.getByRole("button", { name: "Later", exact: true }).click();
  }
  await expect(connect).toHaveCount(0, { timeout: 30_000 });
  await expect(settings.getByText(`WebDAV · ${USERNAME}@${new URL(server.url).host}/dav/ReadAware`)).toBeVisible();
  await expect(syncStatus(settings)).toHaveText(SYNCED, { timeout: 30_000 });
  await closeSettings(app);
}
