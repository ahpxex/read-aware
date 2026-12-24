/**
 * Settings → About as the desktop app runs it: the panel, the software
 * update controller and its channel preference in device-local KV, with the
 * app shell's write-failure toasts mounted beside it, and only the native side
 * answered (`plugin:app|version`, `desktop_update_check`, `set_kv`). The
 * update server is the native updater's to reach; the check command stands in
 * for it.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { LocalWriteFailureToasts } from "@/components/LocalWriteFailureToasts";
import { CHANNEL_KV_KEY } from "@/platform/update-channel";
import { softwareUpdateAtom } from "@/features/update/state/software-update";
import { AboutPanel } from "./AboutPanel";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  await seedLocalKV({ [CHANNEL_KV_KEY]: null });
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

async function renderAbout() {
  await app.render(
    <>
      <LocalWriteFailureToasts />
      <AboutPanel />
    </>,
  );
  await app.screen.findByText(/^0\.7\.1/);
}

test("a channel the store refuses to keep goes back to Stable and says why", async () => {
  await renderAbout();
  app.native.fail("set_kv", "db/locked", "database is locked");

  await app.user.click(app.screen.getByRole("button", { name: "Beta" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Change not saved");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  expect(app.screen.getByRole("button", { name: "Stable" }).getAttribute("aria-pressed")).toBe("true");
});

test("a failed update check says why, and checking again can succeed", async () => {
  await renderAbout();
  app.native.fail("desktop_update_check", "update/network", "dns error: failed to lookup github.com");

  await app.user.click(app.screen.getByRole("button", { name: "Check for updates" }));
  expect(
    await app.screen.findByText("Couldn't reach the update server. Check your connection and try again."),
  ).toBeDefined();
  expect(app.document.body.textContent).not.toContain("dns error");

  app.native.answer("desktop_update_check", null);
  await app.user.click(app.screen.getByRole("button", { name: "Check for updates" }));
  expect(await app.screen.findByText("Up to date")).toBeDefined();
});

test("switching channels during a check is not reported as a failed update", async () => {
  await renderAbout();
  const check = Promise.withResolvers<null>();
  app.native.answer("desktop_update_check", () => check.promise);
  app.native.answer("set_kv", null);

  await app.user.click(app.screen.getByRole("button", { name: "Check for updates" }));
  await app.screen.findByText("Checking...");
  await app.user.click(app.screen.getByRole("button", { name: "Beta" }));
  check.resolve(null);

  // The stable answer is no answer for Beta: nothing checked yet, nothing failed.
  expect(await app.screen.findByRole("button", { name: "Check for updates" })).toBeDefined();
  expect(app.screen.queryByText("Update failed")).toBeNull();
  expect(app.screen.queryByText("Up to date")).toBeNull();
});

test("an installed update whose restart failed offers Restart now, which restarts without installing again", async () => {
  await renderAbout();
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
      "The update is installed, but ReadAware couldn't restart. Restart again, or quit and reopen ReadAware to finish.",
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
