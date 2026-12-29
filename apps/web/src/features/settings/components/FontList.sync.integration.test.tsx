/**
 * A font imported on another device, in this device's font list (the
 * reader's appearance drawer on a phone, Settings → Reading): the registry
 * row arrives with a sync before the font's file does, and the file follows
 * from the relay's own router (`installRelay`) through the scheduler's font
 * hydration, over this device's store (`installSyncDevice`, its font registry
 * and blob store answered here).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { installSyncDevice, type SyncDevice } from "@tests/helpers/sync-device";
import { installRelay, PEER_KDF, type Peer, type TestRelay } from "@tests/helpers/sync-relay";
import { getDefaultStore } from "jotai";
import { observeFontInvalidation } from "@/domain/fonts";
import { deriveMasterKey } from "@/platform/sync-envelope";
import { settingsOpenAtom, settingsSectionRequestAtom } from "@/state/ui";
import { refreshUserFonts } from "../lib/user-fonts";
import { FontList } from "./FontList";

let app: AppDom;
let relay: TestRelay;
let device: SyncDevice;
let peer: Peer;

const FONT = { id: "font-garamond", blobKey: "userfont:font-garamond" };
/** Whether the font's file is in this device's blob store. */
let landed: boolean;
let registryBinding: AbortController;

/** The phone imported EB Garamond: its registry row, as the event carries it. */
const importedOnThePhone = {
  id: "event-phone-font-1",
  type: "userFont.imported",
  hlc: { wallMs: Date.parse("2026-12-21T21:00:00Z"), counter: 0, deviceId: "device-phone" },
  payload: { fontId: FONT.id, name: "EB Garamond", blobKey: FONT.blobKey },
};

beforeEach(async () => {
  app = await installAppDom();
  relay = installRelay();
  device = await installSyncDevice(app.native);
  peer = await relay.peer("reader@example.com");
  await peer.publishKeys("correct horse battery");
  const here = await relay.peer("reader@example.com", "Reader's MacBook Pro");
  await device.signedInAs(peer, here.session);
  landed = false;
  registryBinding = new AbortController();
  // The registry this device's store projects: the font is known once the
  // phone's event is applied, and its bytes are here once they are stored.
  const known = () => device.applied.some((event) => event.type === "userFont.imported");
  app.native
    .answer("user_fonts_list", () =>
      known()
        ? [
            {
              id: FONT.id,
              name: "EB Garamond",
              format: "ttf",
              fileName: "EBGaramond.ttf",
              mimeType: "font/ttf",
              byteSize: 40 * 1024,
              sha256: "a".repeat(64),
              blobKey: FONT.blobKey,
              weight: 400,
              weightMax: null,
              italic: false,
              createdAt: "2026-12-21T21:00:00.000Z",
              bytesLocal: landed,
            },
          ]
        : [],
    )
    .answer("user_font_blob_backlog", () => (known() && !landed ? [{ fontId: FONT.id, blobKey: FONT.blobKey }] : []))
    .answer("blob_download_open", () => ({ token: "download-1", nextPart: 0 }))
    .answer("blob_download_append_raw", null)
    .answer("blob_download_seal_part", null)
    .answer("blob_download_commit", () => {
      landed = true;
      return { sha256: "a".repeat(64), byteSize: 40 * 1024 };
    })
    // The installed families the list offers after the imported ones: none here.
    .answer("list_system_fonts", [])
    // What a pull re-reads besides the fonts: reading time, roamed preferences.
    .answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] })
    .answer("preferences_load_all", []);
});
// Whatever a failed test left behind, the page, the relay and the globals go back.
afterEach(async () => {
  registryBinding.abort();
  try {
    await device?.stop();
  } finally {
    try {
      await app.cleanup();
    } finally {
      relay.restore();
      getDefaultStore().set(settingsOpenAtom, false);
      getDefaultStore().set(settingsSectionRequestAtom, null);
    }
  }
});

/** The font list, its registry following the store as App.tsx binds it. */
async function renderFontList() {
  // initializeUserFonts, for this test's lifetime rather than the process's.
  void refreshUserFonts();
  observeFontInvalidation(() => refreshUserFonts(), registryBinding.signal);
  await app.render(<FontList value={null} defaultLabel="Book default" onChange={() => undefined} />);
}

/** The phone's import arrives here; resolves with the font's row. */
async function phoneImportArrives() {
  await peer.push([importedOnThePhone]);
  relay.ring();
  return app.screen.findByRole("button", { name: /EB Garamond/ });
}

test("a font imported on another device is listed as syncing until its file arrives", async () => {
  await device.boot();
  await renderFontList();

  // The phone's import lands; its file is not on the relay yet.
  expect((await phoneImportArrives()).textContent).toContain("TTF · 40 KB · Syncing…");

  // The phone's upload finishes, and the next thing it writes rings this
  // device: a pull that brings new events starts the download afresh.
  await peer.putBlob(FONT.blobKey, new Uint8Array([0, 1, 0, 0]));
  await peer.push([
    {
      id: "event-phone-star-1",
      type: "book.starred",
      hlc: { wallMs: Date.parse("2026-12-21T21:05:00Z"), counter: 0, deviceId: "device-phone" },
      payload: { bookId: "book-dune", starred: true },
    },
  ]);
  relay.ring();

  await app.screen.findByText("TTF · 40 KB");
  expect(app.screen.queryByText(/Syncing…/)).toBeNull();
});

test("a font that can't download because this device was signed out says so, and leads to signing in", async () => {
  await device.boot();
  await renderFontList();
  expect((await phoneImportArrives()).textContent).toContain("Syncing…");

  // The phone signs this device out; the next sync finds the session gone.
  const here = (await peer.devices()).find((entry) => entry.name === "Reader's MacBook Pro");
  await peer.signOut(here!.id);
  relay.ring();

  await app.screen.findByText("TTF · 40 KB · Sign in to download");
  expect(app.screen.queryByText(/Syncing…/)).toBeNull();
  await app.user.click(app.screen.getByRole("button", { name: "Open Account" }));
  expect(getDefaultStore().get(settingsOpenAtom)).toBe(true);
  expect(getDefaultStore().get(settingsSectionRequestAtom)).toBe("account");
});

test("a font whose synced file is sealed under another key is said to be undecryptable, not syncing", async () => {
  // Another account's key: this device's passphrase cannot open these bytes.
  const foreign = deriveMasterKey("a different passphrase", "b3RoZXItc2FsdC1vdGhlci1zYWx0", PEER_KDF);
  await peer.putBlob(FONT.blobKey, new Uint8Array([0, 1, 0, 0]), foreign);
  await device.boot();
  await renderFontList();
  await phoneImportArrives();

  await app.screen.findByText("TTF · 40 KB · Can’t be decrypted");
  expect(app.screen.queryByText(/Syncing…/)).toBeNull();
  expect(app.screen.getByText(/locked with a different key/)).toBeDefined();
  expect(landed).toBe(false);
});
