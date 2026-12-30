/**
 * Settings → About → the app's updates as the desktop app runs them: the
 * software update controller and its channel preference in device-local KV,
 * with the app shell's write-failure toasts mounted beside it, and only the
 * native side answered (`desktop_update_check`, `set_kv`). The update server is the native updater's to reach; the check
 * command stands in for it.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { LocalWriteFailureToasts } from "@/components/LocalWriteFailureToasts";
import { CHANNEL_KV_KEY } from "@/platform/update-channel";
import { softwareUpdateAtom } from "@/features/update/state/software-update";
import { DEFAULT_GENERAL_SETTINGS, GENERAL_SETTINGS_KEY } from "../lib/general-settings";
import { useGeneralPreferences } from "../hooks/useGeneralSettings";
import { AboutOpening } from "../components/AboutOpening";
import { UpdateRows } from "./UpdateRows";

const AUTO_UPDATE = "Automatically check for updates";
const WHATS_NEW = "Show the “what’s new” notice after updates";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  await seedLocalKV({
    [CHANNEL_KV_KEY]: null,
    [GENERAL_SETTINGS_KEY]: JSON.stringify({ ...DEFAULT_GENERAL_SETTINGS, language: "en" }),
  });
  getDefaultStore().set(softwareUpdateAtom, {
    phase: "idle",
    currentVersion: null,
    availableVersion: null,
    progress: null,
    errorStage: null,
    errorCode: null,
    installedVersion: null,
  });
  app.native.answer("plugin:app|version", "0.7.1");
});
afterEach(() => app.cleanup());

function Updates() {
  const general = useGeneralPreferences();
  return (
    <>
      <AboutOpening />
      <UpdateRows general={general} />
    </>
  );
}

async function renderUpdates() {
  await app.render(
    <>
      <LocalWriteFailureToasts />
      <Updates />
    </>,
  );
  await app.screen.findByRole("switch", { name: WHATS_NEW });
}

test("a channel the store refuses to keep goes back to Stable and says why", async () => {
  await renderUpdates();
  app.native.fail("set_kv", "db/locked", "database is locked");

  await app.user.click(app.screen.getByRole("button", { name: "Beta" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Change not saved");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  expect(app.screen.getByRole("button", { name: "Stable" }).getAttribute("aria-pressed")).toBe("true");
});

test("a failed update check says why, and checking again can succeed", async () => {
  await renderUpdates();
  app.native.fail("desktop_update_check", "update/network", "dns error: failed to lookup github.com");

  await app.user.click(app.screen.getByRole("button", { name: "Check for updates" }));
  expect(
    await app.screen.findByText("Couldn’t reach the update server. Check your connection and try again."),
  ).toBeDefined();
  expect(app.document.body.textContent).not.toContain("dns error");

  app.native.answer("desktop_update_check", null);
  await app.user.click(app.screen.getByRole("button", { name: "Check for updates" }));
  expect(await app.screen.findByText("Up to date")).toBeDefined();
});

test("switching channels during a check is not reported as a failed update", async () => {
  await renderUpdates();
  const check = Promise.withResolvers<null>();
  app.native.answer("desktop_update_check", () => check.promise);
  app.native.answer("set_kv", null);

  await app.user.click(app.screen.getByRole("button", { name: "Check for updates" }));
  await app.screen.findByText("Checking…");
  await app.user.click(app.screen.getByRole("button", { name: "Beta" }));
  check.resolve(null);

  // The stable answer is no answer for Beta: nothing checked yet, nothing failed.
  expect(await app.screen.findByRole("button", { name: "Check for updates" })).toBeDefined();
  expect(app.screen.queryByText("Update failed")).toBeNull();
  expect(app.screen.queryByText("Up to date")).toBeNull();
});

test("an installed update whose restart failed offers Restart now, which restarts without installing again", async () => {
  await renderUpdates();
  app.native.answer("desktop_update_check", { currentVersion: "0.7.1", version: "0.8.0" });
  app.native.answer("desktop_update_install", null);
  // What Tauri answers a command its capabilities refuse: a bare string, no code.
  app.native.answer("plugin:process|restart", () => {
    throw "plugin:process|restart not allowed by ACL";
  });

  await app.user.click(app.screen.getByRole("button", { name: "Check for updates" }));
  await app.screen.findByText("Version 0.8.0 available");
  await app.user.click(app.screen.getByRole("button", { name: "Install update" }));

  // The install did not fail; the restart did, and the panel says so.
  expect(
    await app.screen.findByText(
      "The update is installed, but ReadAware couldn’t restart. Restart again, or quit and reopen ReadAware to finish.",
    ),
  ).toBeDefined();
  expect(app.screen.queryByText("Update failed")).toBeNull();
  expect(app.document.body.textContent).not.toContain("ACL");

  app.native.answer("plugin:process|restart", null);
  await app.user.click(app.screen.getByRole("button", { name: "Restart now" }));
  expect(await app.screen.findByText("Version 0.8.0 installed. Restart to finish.")).toBeDefined();
  expect(app.native.callsTo("plugin:process|restart")).toHaveLength(2);
  expect(app.native.callsTo("desktop_update_install")).toHaveLength(1);
});

test("what the app does about updates by itself is chosen here, and kept", async () => {
  app.native.answer("desktop_startup_enabled", false);
  await renderUpdates();
  for (const name of [AUTO_UPDATE, WHATS_NEW]) {
    await app.user.click(app.screen.getByRole("switch", { name, checked: true }));
    await app.screen.findByRole("switch", { name, checked: false });
  }
  const written = app.native.callsTo("set_kv_batch").at(-1) as { entries: [string, string | null][] };
  const general = written.entries.find(([key]) => key === GENERAL_SETTINGS_KEY);
  expect(JSON.parse(general![1]!)).toMatchObject({ autoUpdate: false, whatsNewDialog: false });
});

const PHONES = {
  "an iPhone": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
  "an Android phone": "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36",
};
for (const [phone, userAgent] of Object.entries(PHONES)) {
  test(`${phone} is offered the updates it can look for itself`, async () => {
    Object.defineProperty(app.window.navigator, "userAgent", { configurable: true, value: userAgent });
    await renderUpdates();
    expect(app.screen.getByRole("switch", { name: WHATS_NEW })).toBeDefined();
    // The App Store updates the iPhone's app.
    expect(app.screen.queryByRole("switch", { name: AUTO_UPDATE }) !== null).toBe(phone === "an Android phone");
  });
}
