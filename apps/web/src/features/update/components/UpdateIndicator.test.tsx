/**
 * The header's update chip as the desktop app runs it: the chip, the shared
 * software update controller and the native updater behind it, with only the
 * native side answered (`desktop_update_check`, `desktop_update_install` and
 * its `ra-desktop-update-progress` events, the process plugin's restart). The
 * update server is the native updater's to reach; the commands stand in for it.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { settingsOpenAtom, settingsSectionRequestAtom } from "@/state/ui";
import { useSoftwareUpdate } from "../hooks/useSoftwareUpdate";
import { CHANNEL_KV_KEY } from "@/platform/update-channel";
import { softwareUpdateAtom } from "../state/software-update";
import { UpdateIndicator } from "./UpdateIndicator";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  await seedLocalKV({ [CHANNEL_KV_KEY]: null });
  const store = getDefaultStore();
  store.set(softwareUpdateAtom, {
    phase: "idle",
    currentVersion: "0.7.1",
    availableVersion: null,
    progress: null,
    errorStage: null,
    errorCode: null,
  });
  store.set(settingsOpenAtom, false);
  store.set(settingsSectionRequestAtom, null);
});
afterEach(() => app.cleanup());

/** The app's launch check, as `App` runs it, beside the header's chip. */
function Header() {
  const { checkForUpdates } = useSoftwareUpdate();
  return (
    <>
      <button type="button" onClick={() => void checkForUpdates()}>
        Launch check
      </button>
      <UpdateIndicator />
    </>
  );
}

/** The launch check finds 0.8.0; the chip offers it. */
async function updateFound() {
  app.native.answer("desktop_update_check", { currentVersion: "0.7.1", version: "0.8.0" });
  await app.render(<Header />);
  await app.user.click(app.screen.getByRole("button", { name: "Launch check" }));
  return app.screen.findByRole("button", { name: "Update available" });
}

test("an install shows the native updater's download, then installs and restarts", async () => {
  const install = Promise.withResolvers<null>();
  app.native.answer("desktop_update_install", () => install.promise);
  app.native.answer("plugin:process|restart", null);
  await app.user.click(await updateFound());
  await app.screen.findByRole("button", { name: "Downloading update..." });

  await app.emit("ra-desktop-update-progress", { downloaded: 40, total: 100, finished: false });
  await app.screen.findByRole("button", { name: "Downloading 40%" });
  await app.emit("ra-desktop-update-progress", { downloaded: 0, total: null, finished: true });
  await app.screen.findByRole("button", { name: "Installing update..." });
  install.resolve(null);

  await eventually(() => expect(app.native.callsTo("plugin:process|restart")).toHaveLength(1));
});

test("an install the connection broke says why and retries by checking again", async () => {
  app.native.fail("desktop_update_install", "update/network", "error sending request for url (https://github.com/…)");
  await app.user.click(await updateFound());

  const failed = await app.screen.findByRole("button", {
    name: "Update failed. Retry",
    description: "Couldn't reach the update server. Check your connection and try again.",
  });
  expect(app.document.body.textContent).not.toContain("error sending request");
  await app.user.click(failed);

  await app.screen.findByRole("button", { name: "Update available" });
  expect(app.native.callsTo("desktop_update_check")).toHaveLength(2);
});

test("an install the release itself fails offers no retry and points to where the reason stands", async () => {
  app.native.fail("desktop_update_install", "update/invalid-release", "minisign: signature mismatch");
  await app.user.click(await updateFound());

  const failed = await app.screen.findByRole("button", {
    name: "Update failed",
    description: "The update failed verification and wasn't installed.",
  });
  expect(app.document.body.textContent).not.toContain("minisign");
  await app.user.click(failed);

  // Settings → About, where the update and its failure live; nothing is tried again.
  expect(getDefaultStore().get(settingsOpenAtom)).toBe(true);
  expect(getDefaultStore().get(settingsSectionRequestAtom)).toBe("about");
  expect(app.native.callsTo("desktop_update_check")).toHaveLength(1);
  expect(app.native.callsTo("desktop_update_install")).toHaveLength(1);
});
