/**
 * Settings → Plugins' installed list as the desktop app runs it: the panel,
 * the plugin host's boot enumeration and its enable/disable lifecycle, the
 * plugin store's atoms and its device-local writes, with only the native
 * plugin file manager answered (`plugins_list`, the app version) and each
 * plugin's sandbox Worker stood in for.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { initializePlugins } from "@/features/plugins/runtime/plugin-host";
import { updatePluginsFromMarketplace } from "@/features/plugins/runtime/plugin-updates";
import { installedPluginsAtom, pluginsListFailureAtom } from "@/features/plugins/state/plugin-store";
import { PluginsPanel } from "./PluginsPanel";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  getDefaultStore().set(installedPluginsAtom, []);
});
afterEach(async () => {
  await app.cleanup();
  // Left failed, the next file to open Settings → Plugins would ask the shell again.
  getDefaultStore().set(pluginsListFailureAtom, null);
});

// A listing that succeeds finishes the host's one-time boot (it starts
// publishing to the shell for the rest of the process), so these tests keep
// the listing failing: what they prove is that a failure is shown and asked
// again, never remembered as an empty list.
test("installed plugins the shell could not list are an error, never the empty list's hint, and opening the page lists again", async () => {
  app.native.answer("plugin:app|version", "0.7.1");
  app.native.fail("plugins_list", "fs/no-space", "No space left on device (os error 28)");
  await initializePlugins();
  expect(app.native.callsTo("plugins_list")).toHaveLength(1);

  await app.render(<PluginsPanel />);

  // Opening the page asks again: the boot's failure is not the session's answer.
  const alert = await app.screen.findByRole("alert");
  expect(app.native.callsTo("plugins_list")).toHaveLength(2);
  expect(alert.textContent).toContain("Couldn't list your installed plugins");
  expect(alert.textContent).toContain("The disk is full. Free up space and try again.");
  expect(alert.textContent).not.toContain("os error");
  expect(app.screen.queryByText(/No plugins installed/)).toBeNull();
  // Asking again cannot simply work until space is freed, so no retry is offered.
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("a listing that may pass on its own offers a retry, which lists again", async () => {
  app.native.answer("plugin:app|version", "0.7.1");
  app.native.fail("plugins_list", "db/locked", "database is locked");
  await initializePlugins();
  await app.render(<PluginsPanel />);
  await app.screen.findByRole("alert");
  const asked = app.native.callsTo("plugins_list").length;

  app.native.fail("plugins_list", "fs/permission", "Permission denied (os error 13)");
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));

  expect((await app.screen.findByRole("alert")).textContent).toContain(
    "ReadAware doesn't have permission to access a needed file.",
  );
  expect(app.native.callsTo("plugins_list")).toHaveLength(asked + 1);
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("a boot that could not list the plugins does not spend the day's marketplace update check", async () => {
  app.native.answer("plugin:app|version", "0.7.1");
  app.native.fail("plugins_list", "fs/permission", "Permission denied (os error 13)");
  const fetched: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL) => {
    fetched.push(input.toString());
    return new Response(JSON.stringify({ plugins: [] }));
  }) as typeof fetch;
  try {
    await initializePlugins();
    // As the app does ten seconds after boot.
    await updatePluginsFromMarketplace();
  } finally {
    globalThis.fetch = realFetch;
  }

  // Unknown installed plugins are not "nothing to update": the check is left
  // for a boot that lists them, rather than recorded as done for the day.
  expect(fetched).toEqual([]);
  expect(app.native.callsTo("set_kv")).toEqual([]);
});
