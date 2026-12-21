/**
 * Settings → Account as the desktop app runs it, end to end within the web
 * app: the page, the connect dialog, the connection hook, the sync scheduler
 * and engine, and the relay client — over the native shell for this device's
 * store (`installSyncDevice`) and the relay's own router for the server
 * (`installRelay`). Nothing between the page and the relay's HTTP API is a
 * stand-in, so what a reader sees after signing in, being signed out from
 * another device or losing the relay is what the app does.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { installSyncDevice, type SyncDevice } from "@tests/helpers/sync-device";
import { installRelay, type TestRelay } from "@tests/helpers/sync-relay";
import { AccountPanel } from "./AccountPanel";

let app: AppDom;
let relay: TestRelay;
let device: SyncDevice;

beforeEach(async () => {
  app = await installAppDom();
  relay = installRelay();
  device = await installSyncDevice(app.native);
});
afterEach(async () => {
  await device?.stop();
  await app.cleanup();
  relay.restore();
});

async function openConnect() {
  await app.render(<AccountPanel />);
  await app.user.click(await app.screen.findByRole("button", { name: "Connect account" }));
  const dialog = await app.screen.findByRole("dialog", { name: "Connect account" });
  return dialog;
}

test("a first device signs in by email, chooses the passphrase and lands on its account", async () => {
  await device.boot();
  await openConnect();
  await app.user.click(app.screen.getByRole("button", { name: "Continue" }));
  await app.user.type(app.screen.getByRole("textbox", { name: "Email" }), "reader@example.com");
  await app.user.click(app.screen.getByRole("button", { name: "Send sign-in link" }));

  // The relay echoes the link's token in this deployment: it is filled in.
  const token = await app.screen.findByRole("textbox", { name: "Sign-in link or token" });
  expect((token as HTMLInputElement).value).not.toBe("");
  await app.user.click(app.screen.getByRole("button", { name: "Continue" }));

  // Which account opened, before any passphrase is asked for.
  await app.screen.findByText("reader@example.com");
  expect(app.screen.queryByLabelText("Encryption passphrase")).toBeNull();
  await app.user.click(app.screen.getByRole("button", { name: "Continue" }));

  await app.user.type(await app.screen.findByLabelText("Encryption passphrase"), "correct horse battery");
  await app.user.click(app.screen.getByRole("button", { name: "Connect" }));

  await app.screen.findByRole("heading", { name: "Save your recovery kit" }, { timeout: 5_000 });
  await eventually(() => expect(device.profile.syncEnabled).toBe(true));
  expect(device.secrets.get("sync.session")).toBeTruthy();
}, 15_000);
