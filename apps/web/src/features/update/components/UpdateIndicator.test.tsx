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
    installedVersion: null,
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

const RESTART_FAILED =
  "The update is installed, but ReadAware couldn't restart. Restart again, or quit and reopen ReadAware to finish.";

/** What Tauri answers a command its capabilities refuse: a bare string, no code. */
const refusedRestart = () => {
  throw "plugin:process|restart not allowed by ACL";
};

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
  // Until the app is gone, the chip says the update is installed and waits for the restart.
  await app.screen.findByRole("button", {
    name: "Restart to finish update",
    description: "Version 0.8.0 is installed. Restart ReadAware to finish the update.",
  });
});

test("an installed update whose restart the system refuses waits for a restart and says the restart failed", async () => {
  app.native.answer("desktop_update_install", null);
  app.native.answer("plugin:process|restart", refusedRestart);
  await app.user.click(await updateFound());

  // The install did not fail: the chip offers the restart, and says why it is still needed.
  const restart = await app.screen.findByRole("button", {
    name: "Restart to finish update",
    description: RESTART_FAILED,
  });
  expect(app.screen.queryByRole("button", { name: /^Update failed/ })).toBeNull();
  expect(app.document.body.textContent).not.toContain("ACL");

  // Restarting again tries the restart alone; nothing is downloaded or installed again.
  app.native.answer("plugin:process|restart", null);
  await app.user.click(restart);
  await eventually(() => expect(app.native.callsTo("plugin:process|restart")).toHaveLength(2));
  await app.screen.findByRole("button", {
    name: "Restart to finish update",
    description: "Version 0.8.0 is installed. Restart ReadAware to finish the update.",
  });
  expect(app.native.callsTo("desktop_update_install")).toHaveLength(1);
});

test("a check while an installed update waits for its restart does not download it again", async () => {
  app.native.answer("desktop_update_install", null);
  app.native.answer("plugin:process|restart", refusedRestart);
  await app.user.click(await updateFound());
  await app.screen.findByRole("button", { name: "Restart to finish update", description: RESTART_FAILED });

  // The feed still offers 0.8.0, which the running 0.7.1 is older than.
  await app.user.click(app.screen.getByRole("button", { name: "Launch check" }));
  await eventually(() => expect(app.native.callsTo("desktop_update_check")).toHaveLength(2));
  const restart = await app.screen.findByRole("button", {
    name: "Restart to finish update",
    description: "Version 0.8.0 is installed. Restart ReadAware to finish the update.",
  });
  expect(app.screen.queryByRole("button", { name: "Update available" })).toBeNull();

  // Its click restarts; the update is never downloaded twice.
  await app.user.click(restart);
  await eventually(() => expect(app.native.callsTo("plugin:process|restart")).toHaveLength(2));
  expect(app.native.callsTo("desktop_update_install")).toHaveLength(1);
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
    description: "The update may have been damaged or altered, so it wasn't installed.",
  });
  expect(app.document.body.textContent).not.toContain("minisign");
  await app.user.click(failed);

  // Settings → About, where the update and its failure live; nothing is tried again.
  expect(getDefaultStore().get(settingsOpenAtom)).toBe(true);
  expect(getDefaultStore().get(settingsSectionRequestAtom)).toBe("about");
  expect(app.native.callsTo("desktop_update_check")).toHaveLength(1);
  expect(app.native.callsTo("desktop_update_install")).toHaveLength(1);
});
