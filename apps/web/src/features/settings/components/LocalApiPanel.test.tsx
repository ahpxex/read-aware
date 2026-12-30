/**
 * Settings → Local API as the desktop app runs it: the panel, `useLocalApi`
 * and the document's bridge to the native local API server
 * (`platform/local-api`), with only the native side answered.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { stopLocalApiBridge } from "@/platform/local-api";
import { SettingsStandIn } from "@/story-support/settings-page";
import { AIPanel } from "../sections/AIPanel";

function LocalApiPage() {
  return (
    <SettingsStandIn at="ai/localApi">
      <AIPanel />
    </SettingsStandIn>
  );
}

const STATUS = { enabled: true, running: true, baseUrl: "http://127.0.0.1:47321", errorCode: null };

let app: AppDom;
beforeEach(async () => {
  // The bridge lives for the document; this test starts without one.
  stopLocalApiBridge();
  app = await installAppDom();
  app.native.answer("local_api_attach", STATUS).answer("local_api_status", STATUS);
  // The section also reads which account built-in AI would use: none here.
  app.native.answer("sync_profile_get", {
    syncEnabled: false,
    remoteAccountId: null,
    encryptionKeyRef: null,
    lastPushAt: null,
    lastPullAt: null,
  });
});
afterEach(async () => {
  stopLocalApiBridge();
  await app.cleanup();
});

// Tauri's event plugin refuses a listener with text (a capability or event
// name it does not allow), which asking again in the same view cannot fix; the
// failed attempt is still forgotten, so the next visit to the panel attaches.
test("a bridge that failed to start says so without a reload, and the next visit starts it", async () => {
  app.native.reject("plugin:event|listen", "event listener refused");
  await app.render(<LocalApiPage />);
  await app.screen.findByText("Something went wrong. Details are in the app log.");
  expect(app.screen.queryByRole("button", { name: "Reload status" })).toBeNull();
  expect(app.native.callsTo("local_api_attach")).toHaveLength(0);

  app.native.forget("plugin:event|listen");
  await app.render(null);
  await app.render(<LocalApiPage />);

  expect(await app.screen.findByText(STATUS.baseUrl)).toBeDefined();
  expect(app.native.callsTo("local_api_attach")).toHaveLength(1);
});

test("a bridge the shell refused to attach is attached again on refresh", async () => {
  app.native.fail("local_api_attach", "db/locked", "database is locked");
  await app.render(<LocalApiPage />);
  const refresh = await app.screen.findByRole("button", { name: "Reload status" });

  app.native.answer("local_api_attach", STATUS);
  await app.user.click(refresh);

  await app.screen.findByText(STATUS.baseUrl);
  expect(app.native.callsTo("local_api_attach")).toHaveLength(2);
});

test("a status that cannot be read for a reason asking again cannot fix says so, without a reload", async () => {
  app.native.fail("local_api_status", "secrets/unavailable", "Invalid local API credentials");
  await app.render(<LocalApiPage />);

  await app.screen.findByText(
    "ReadAware can’t reach this device’s password storage, so your keys can’t be saved or read.",
  );
  expect(app.screen.queryByRole("button", { name: "Reload status" })).toBeNull();
});

test("what connects another app is offered once reading is allowed", async () => {
  const off = { ...STATUS, enabled: false, running: false };
  app.native.answer("local_api_attach", off).answer("local_api_status", off);
  await app.render(<LocalApiPage />);
  const allow = await app.screen.findByRole("switch", {
    name: "Allow other AI apps to read ReadAware",
    checked: false,
  });
  expect(app.screen.queryByRole("button", { name: /copy/i })).toBeNull();

  app.native.answer("local_api_set_enabled", STATUS).answer("local_api_status", STATUS);
  await app.user.click(allow);
  await app.screen.findByRole("button", { name: "Copy installation prompt" });
});
