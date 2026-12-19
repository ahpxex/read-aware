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

/** Every stored file that holds one of `needles` as UTF-8 text, with the needle found. */
export function storedInTheClear(files: Map<string, Uint8Array>, needles: string[]): string[] {
  const hits: string[] = [];
  for (const [path, bytes] of files) {
    const content = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (const needle of needles) if (content.includes(needle, 0, "utf8")) hits.push(`${path}: ${needle}`);
  }
  return hits;
}
