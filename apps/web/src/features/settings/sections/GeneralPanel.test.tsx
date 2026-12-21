/**
 * Settings → General as the desktop app runs it: the panel,
 * `useGeneralSettings`, the settings domain's read and update commands and the
 * device-local KV queue they commit through, with only the native side
 * answered (`desktop_startup_enabled`, `set_kv_batch`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { DEFAULT_GENERAL_SETTINGS, GENERAL_SETTINGS_KEY } from "../lib/general-settings";
import { GeneralPanel } from "./GeneralPanel";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  await seedLocalKV({ [GENERAL_SETTINGS_KEY]: JSON.stringify({ ...DEFAULT_GENERAL_SETTINGS, language: "en" }) });
});
afterEach(() => app.cleanup());

const WHATS_NEW = 'Show the "what\'s new" notice after updates';

test("a setting the store refuses to keep goes back to its old value and says why", async () => {
  app.native.answer("desktop_startup_enabled", false);
  await app.render(<GeneralPanel />);
  const toggle = await app.screen.findByRole("switch", { name: WHATS_NEW });
  expect(toggle.getAttribute("aria-checked")).toBe("true");

  app.native.fail("set_kv_batch", "db/locked", "database is locked");
  await app.user.click(toggle);

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("The local database is busy. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  expect(app.screen.getByRole("switch", { name: WHATS_NEW }).getAttribute("aria-checked")).toBe("true");
});

test("a startup registration the shell cannot read is an error with a retry, not “off”", async () => {
  app.native.fail("desktop_startup_enabled", "db/locked", "database is locked");
  await app.render(<GeneralPanel />);

  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("The local database is busy. Try again in a moment.");
  expect((app.screen.getByRole("switch", { name: "Launch at startup" }) as HTMLButtonElement).disabled).toBe(true);

  app.native.answer("desktop_startup_enabled", true);
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  await app.screen.findByRole("switch", { name: "Launch at startup", checked: true });
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("a general setting changed on another device shows in the open panel", async () => {
  app.native.answer("desktop_startup_enabled", false);
  await app.render(<GeneralPanel />);
  await app.screen.findByRole("switch", { name: WHATS_NEW, checked: true });

  // What a sync pull or the `ra` CLI does to this device's settings.
  await act(() =>
    seedLocalKV({
      [GENERAL_SETTINGS_KEY]: JSON.stringify({ ...DEFAULT_GENERAL_SETTINGS, language: "en", whatsNewDialog: false }),
    }),
  );

  await app.screen.findByRole("switch", { name: WHATS_NEW, checked: false });
});
