/**
 * Sync steps shared by the account (relay) and WebDAV suites: both backends
 * show the same Status row with a Sync now button, on their own settings page.
 */
import { type App, expect, type Locator } from "@ahpx/understudy";
import { closeSettings } from "./ui";

/**
 * A finished sync with nothing left waiting to send. A transport (WebDAV)
 * adds that it syncs only on request; a waiting change would add "Waiting to
 * send: …" instead.
 */
export const SYNCED = /^Last synced [^·]+(?: · Syncs only when you press Sync now)?$/;

/** Opens the settings page of a sync backend and returns it. */
export type OpenSyncSettings = (app: App) => Promise<Locator>;

/** The description under the sync "Status" row: progress, the last sync, or an error. */
export function syncStatus(app: App, settings: Locator): Locator {
  return settings
    .locator("div")
    .filter({ has: app.getByText("Status", { exact: true }) })
    .last()
    .locator("p")
    .nth(1);
}

/**
 * The header's sync chip, named by what the running sync does. It shows only
 * once a sync has run for a moment, and goes when the sync is over; with
 * Settings closed nothing else in the window has these names.
 */
export function syncIndicator(app: App): Locator {
  return app.getByRole("button", { name: /^(?:Syncing…|Uploading \d+ of \d+|Downloading…)$/ });
}

/**
 * Presses Sync now until a sync finishes with nothing left to send, as a
 * reader does: a change committed while a sync runs (leaving a book records
 * the reading session a moment later) waits for the next sync.
 */
export async function syncNow(app: App, open: OpenSyncSettings): Promise<void> {
  const settings = await open(app);
  const button = settings.getByRole("button", { name: "Sync now" });
  await expect(async () => {
    await expect(button).toBeEnabled({ timeout: 30_000 });
    await button.click();
    await expect(button).toBeEnabled({ timeout: 30_000 });
    await expect(syncStatus(app, settings)).toHaveText(SYNCED, { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await closeSettings(app);
}

/** The account the relay suites sign in to, and its encryption passphrase. */
export const ACCOUNT_EMAIL = "reader@example.com";
export const PASSPHRASE = "correct horse battery staple";

/**
 * Signs in to the account by email and connects, the way a reader does:
 * Connect account, the sign-in link (the local relay hands its token back,
 * and the dialog fills it in), a look at which account it opened, then the
 * passphrase. The first device of an account sets the passphrase; a later
 * one must enter the same.
 */
export async function connectRelayAccount(
  app: App,
  account: "new" | "existing",
  open: OpenSyncSettings,
): Promise<void> {
  const settings = await open(app);
  await settings.getByRole("button", { name: "Connect account" }).click();
  const connect = app.getByRole("dialog", { name: "Connect account" });
  await connect.getByRole("textbox", { name: "Email" }).fill(ACCOUNT_EMAIL);
  await connect.getByRole("button", { name: "Send sign-in link" }).click();
  await expect(connect.getByRole("textbox", { name: "Sign-in link or token" })).toHaveValue(/^\S{20,}$/);
  await connect.getByRole("button", { name: "Continue" }).click();

  await expect(connect.getByText(ACCOUNT_EMAIL, { exact: true })).toBeVisible();
  const fresh = connect.getByText(/^This account has no encryption passphrase yet/);
  if (account === "new") await expect(fresh).toBeVisible();
  else await expect(fresh).toHaveCount(0);
  await connect.getByRole("button", { name: "Continue" }).click();

  const passphrase = connect.getByLabel("Encryption passphrase");
  const submit = connect.getByRole("button", { name: "Connect", exact: true });
  if (account === "new") {
    await passphrase.fill("short");
    await submit.click();
    await expect(connect.getByText("Use at least 8 characters.")).toBeVisible();
  } else {
    await passphrase.fill("not the passphrase");
    await submit.click();
    await expect(connect.getByText("That passphrase doesn't match this account.")).toBeVisible();
  }
  await passphrase.fill(PASSPHRASE);
  await submit.click();
  await expect(connect).toHaveCount(0, { timeout: 30_000 });
  // The first sync starts by itself.
  await expect(syncStatus(app, settings)).toHaveText(SYNCED, { timeout: 30_000 });
  await closeSettings(app);
}

/** Every stored file that holds one of `needles` as UTF-8 text, with the needle found. */
export function storedInTheClear(files: Map<string, Uint8Array>, needles: string[]): string[] {
  const hits: string[] = [];
  for (const [path, bytes] of files) {
    const content = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (const needle of needles) if (content.includes(needle, 0, "utf8")) hits.push(`${path}: ${needle}`);
  }
  return hits;
}
