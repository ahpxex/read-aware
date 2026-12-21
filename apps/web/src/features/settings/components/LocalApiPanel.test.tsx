/**
 * Settings → Local API as the desktop app runs it: the panel, `useLocalApi`
 * and the document's bridge to the native local API server
 * (`platform/local-api`), with only the native side answered.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { stopLocalApiBridge } from "@/platform/local-api";
import { LocalApiPanel } from "./LocalApiPanel";

const STATUS = { enabled: true, running: true, baseUrl: "http://127.0.0.1:47321", errorCode: null };

let app: AppDom;
beforeEach(async () => {
  // The bridge lives for the document; this test starts without one.
  stopLocalApiBridge();
  app = await installAppDom();
  app.native.answer("local_api_attach", STATUS).answer("local_api_status", STATUS);
});
afterEach(async () => {
  stopLocalApiBridge();
  await app.cleanup();
});

test("a bridge that failed to start is started again on refresh", async () => {
  app.native.fail("plugin:event|listen", "ui/unavailable", "event listener refused");
  await app.render(<LocalApiPanel />);
  const refresh = await app.screen.findByRole("button", { name: "Reload status" });
  expect(app.native.callsTo("local_api_attach")).toHaveLength(0);

  app.native.forget("plugin:event|listen");
  await app.user.click(refresh);

  const address = await app.screen.findByRole("textbox", { name: "API address" });
  expect((address as HTMLInputElement).value).toBe(STATUS.baseUrl);
  expect(app.native.callsTo("local_api_attach")).toHaveLength(1);
});

test("a bridge the shell refused to attach is attached again on refresh", async () => {
  app.native.fail("local_api_attach", "db/locked", "database is locked");
  await app.render(<LocalApiPanel />);
  const refresh = await app.screen.findByRole("button", { name: "Reload status" });

  app.native.answer("local_api_attach", STATUS);
  await app.user.click(refresh);

  await app.screen.findByRole("textbox", { name: "API address" });
  expect(app.native.callsTo("local_api_attach")).toHaveLength(2);
});

test("a status that cannot be read for a reason asking again cannot fix says so, without a reload", async () => {
  app.native.fail("local_api_status", "platform/desktop-only", "not on this platform");
  await app.render(<LocalApiPanel />);

  await app.screen.findByText("This is only available in the desktop app.");
  expect(app.screen.queryByRole("button", { name: "Reload status" })).toBeNull();
});
