/**
 * Sync steps shared by the account (relay) and WebDAV suites: both backends
 * show the same Sync section, on their own settings page: where sync stands in
 * a heading, what that means in the line under it, and the one thing to press.
 */
import { type App, expect, type Locator } from "@ahpx/understudy";
import { closeSettings } from "./ui";

/**
 * The line under the heading once a sync has finished with nothing left to
 * send: only then does it name the last sync. The account's other devices put
 * the number of books before it; a transport (WebDAV) adds that it syncs only
 * on request.
 */
export const SYNCED = /^(?:\d+ books?, all synced\. )?Last synced [^.]+\.(?: Syncs only when you press Sync now\.)?$/;

/** The line while the server takes nothing: when it goes on by itself, and what still works. */
export const RESUMES_BY_ITSELF =
  /^The server isn’t accepting more right now\. Sync resumes by itself at \d\d:\d\d(?: [AP]M)?\. Reading and notes work as usual\.$/;

/** Opens the settings page of a sync backend and returns it. */
export type OpenSyncSettings = (app: App) => Promise<Locator>;

/**
 * The two settings pages of a ReadAware account: Account, where it signs in
 * and shows its plan, and Data & Sync, where its sync status is.
 */
export type RelaySettings = { account: OpenSyncSettings; sync: OpenSyncSettings };

const syncSection = (settings: Locator) => settings.getByRole("region", { name: "Sync", exact: true });

/** Where sync stands, in one sentence. */
export function syncHeading(settings: Locator): Locator {
  // On a plugin's page the section has its name over the plate as well.
  return syncSection(settings)
    .getByRole("heading")
    .filter({ hasNotText: /^Sync$/ })
    .first();
}

/** The line under the heading: progress, the last sync, or what is wrong and what still works. */
export function syncStatus(settings: Locator): Locator {
  // A paragraph has no accessible name; the line is the section's first.
  return syncSection(settings).locator("p").first();
}

/** Starts a sync. */
export function syncButton(settings: Locator): Locator {
  return syncSection(settings).getByRole("button", { name: "Sync now" });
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
export async function syncNow(app: App, open: OpenSyncSettings, { timeout = 60_000 } = {}): Promise<void> {
  const settings = await open(app);
  const button = syncButton(settings);
  await expect(async () => {
    await expect(button).toBeEnabled({ timeout: 30_000 });
    await button.click();
    await expect(button).toBeEnabled({ timeout: 30_000 });
    await expect(syncStatus(settings)).toHaveText(SYNCED, { timeout: 2_000 });
  }).toPass({ timeout });
  await closeSettings(app);
}

/** The account the relay suites sign in to, and its encryption passphrase. */
export const ACCOUNT_EMAIL = "reader@example.com";
export const PASSPHRASE = "correct horse battery staple";

/** How a device connects beyond the defaults of {@link connectRelayAccount}. */
export interface ConnectRelayOptions {
  /**
   * Connects an existing account with this recovery key in place of the
   * passphrase, as a reader who forgot it does.
   */
  recoveryKey?: string;
  /**
   * What the first device of an account does on the recovery kit step, which
   * follows its connect; by default the reader puts it off with Later. The
   * step must close the dialog.
   */
  kit?: (step: Locator) => Promise<void>;
  /**
   * Runs as soon as the reader presses Connect for the last time, before the
   * first sync can have finished: what the app says about that sync in a toast
   * is gone six seconds later, sooner than the rest of the connect takes on a
   * slow machine.
   */
  connected?: () => Promise<void>;
  /**
   * Whether to wait for Data & Sync to show the first sync finished (the
   * default). A device whose network the test keeps from finishing a sync
   * connects without it.
   */
  awaitFirstSync?: boolean;
}

/**
 * Signs in to the account by email and connects, the way a reader does, on
 * the Account page: Connect account, a look at what sync gives, the sign-in
 * link (the local relay hands its token back, and the dialog fills it in), a
 * look at which account it opened, then the passphrase or the recovery key.
 * The first device of an account sets the passphrase and is then offered its
 * recovery kit; a later one must enter the same passphrase, or the recovery
 * key. The first sync then finishes by itself, as Data & Sync shows.
 */
export async function connectRelayAccount(
  app: App,
  account: "new" | "existing",
  open: RelaySettings,
  options: ConnectRelayOptions = {},
): Promise<void> {
  const settings = await open.account(app);
  await settings.getByRole("button", { name: "Connect account" }).click();
  const connect = app.getByRole("dialog", { name: "Connect account" });
  await expect(connect.getByRole("heading", { name: "Your library, on every device" })).toBeVisible();
  await connect.getByRole("button", { name: "Continue", exact: true }).click();
  // Pressed with nothing written, the button says what is missing; Enter then sends.
  const email = connect.getByRole("textbox", { name: "Email" });
  await connect.getByRole("button", { name: "Send sign-in link" }).click();
  await expect(connect.getByText("Enter your email address first.")).toBeVisible();
  await expect(email).toBeFocused();
  await email.fill(ACCOUNT_EMAIL);
  await email.press("Enter");
  await expect(connect.getByRole("textbox", { name: "Sign-in link or token" })).toHaveValue(/^\S{20,}$/);
  await connect.getByRole("button", { name: "Continue", exact: true }).click();

  await expect(connect.getByText(ACCOUNT_EMAIL, { exact: true })).toBeVisible();
  const fresh = connect.getByText(/^This account has no encryption passphrase yet/);
  if (account === "new") await expect(fresh).toBeVisible();
  else await expect(fresh).toHaveCount(0);
  await connect.getByRole("button", { name: "Continue", exact: true }).click();

  const submit = connect.getByRole("button", { name: "Connect", exact: true });
  const useRecoveryKey = connect.getByRole("button", { name: "Use recovery key instead" });
  if (account === "new") {
    // A recovery key opens only an account that already has a passphrase.
    await expect(useRecoveryKey).toHaveCount(0);
    const passphrase = connect.getByLabel("Encryption passphrase");
    await passphrase.fill("short");
    await submit.click();
    await expect(connect.getByText("Use at least 8 characters.")).toBeVisible();
    await passphrase.fill(PASSPHRASE);
  } else if (options.recoveryKey) {
    await useRecoveryKey.click();
    const field = connect.getByRole("textbox", { name: "Recovery key" });
    // One symbol off is caught before anything is sent.
    await field.fill(withTypo(options.recoveryKey));
    await submit.click();
    await expect(connect.getByText(/^There’s a typo in this recovery key/)).toBeVisible();
    // Case, spaces and dashes do not matter.
    await field.fill(options.recoveryKey.toLowerCase().replaceAll("-", " "));
  } else {
    const passphrase = connect.getByLabel("Encryption passphrase");
    await passphrase.fill("not the passphrase");
    await submit.click();
    await expect(connect.getByText("That passphrase doesn’t match this account.")).toBeVisible();
    await passphrase.fill(PASSPHRASE);
  }
  await connect
    .getByRole("textbox", { name: options.recoveryKey ? "Recovery key" : "Encryption passphrase" })
    .press("Enter");
  await options.connected?.();

  if (account === "new") {
    // The device that chose the passphrase is offered its recovery kit.
    const kit = connect.getByRole("heading", { name: "Save your recovery kit" });
    await expect(kit).toBeVisible({ timeout: 30_000 });
    if (options.kit) await options.kit(connect);
    else await connect.getByRole("button", { name: "Later", exact: true }).click();
  }
  await expect(connect).toHaveCount(0, { timeout: 30_000 });
  // The Account page now shows who is signed in on this device.
  await expect(settings.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await closeSettings(app);
  if (options.awaitFirstSync === false) return;
  // The first sync starts by itself.
  const sync = await open.sync(app);
  await expect(syncStatus(sync)).toHaveText(SYNCED, { timeout: 30_000 });
  await closeSettings(app);
}

/** A recovery key as printed in a kit: groups of five after the version symbol. */
export const RECOVERY_KEY = /1[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{5}){10}/;

/** The recovery key with one symbol of its key part changed, as a misread would. */
function withTypo(recoveryKey: string): string {
  const at = 7;
  const swapped = recoveryKey[at] === "7" ? "8" : "7";
  return recoveryKey.slice(0, at) + swapped + recoveryKey.slice(at + 1);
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
