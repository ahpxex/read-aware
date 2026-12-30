/**
 * Settings → General as the desktop app runs it: the panel,
 * `useGeneralSettings`, the settings domain's read and update commands and the
 * device-local KV queue they commit through, with only the native side
 * answered (`desktop_startup_enabled`, `command_line_tool_*`, `set_kv_batch`).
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
  app.native.answer("command_line_tool_status", { state: "unavailable", directory: null, onPath: false });
});
afterEach(() => app.cleanup());

const WHATS_NEW = "Show the “what’s new” notice after updates";

test("a setting the store refuses to keep goes back to its old value and says why", async () => {
  app.native.answer("desktop_startup_enabled", false);
  await app.render(<GeneralPanel />);
  const toggle = await app.screen.findByRole("switch", { name: WHATS_NEW });
  expect(toggle.getAttribute("aria-checked")).toBe("true");

  app.native.fail("set_kv_batch", "db/locked", "database is locked");
  await app.user.click(toggle);

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  expect(app.screen.getByRole("switch", { name: WHATS_NEW }).getAttribute("aria-checked")).toBe("true");
});

test("a startup registration the shell cannot read is an error with a retry, not “off”", async () => {
  app.native.fail("desktop_startup_enabled", "db/locked", "database is locked");
  await app.render(<GeneralPanel />);

  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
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

test("a switch pressed the moment the one before it is saved is saved as well", async () => {
  app.native.answer("desktop_startup_enabled", false);
  await app.render(<GeneralPanel />);
  const crash = await app.screen.findByRole("switch", { name: "Ask to send a report after a crash", checked: true });
  // Every switch is off while one is being saved; this one is pressed as soon as the page shows it can be,
  // which is before React has run the effects of that render.
  const pressed = new Promise<void>((resolve) => {
    const observer = new app.window.MutationObserver(() => {
      if ((crash as HTMLButtonElement).disabled) return;
      observer.disconnect();
      crash.click();
      resolve();
    });
    observer.observe(crash, { attributes: true, attributeFilter: ["disabled"] });
  });

  await app.user.click(app.screen.getByRole("switch", { name: WHATS_NEW }));
  await pressed;

  await app.screen.findByRole("switch", { name: "Ask to send a report after a crash", checked: false });
  await app.screen.findByRole("switch", { name: WHATS_NEW, checked: false });
});

test("a general setting saves while the startup registration cannot be read, and the switch keeps saying so", async () => {
  app.native.fail("desktop_startup_enabled", "settings/unavailable", "Reading startup registration: denied");
  await app.render(<GeneralPanel />);
  await app.screen.findByRole("alert");
  const toggle = app.screen.getByRole("switch", { name: WHATS_NEW, checked: true });

  await app.user.click(toggle);

  await app.screen.findByRole("switch", { name: WHATS_NEW, checked: false });
  const written = app.native.callsTo("set_kv_batch").at(-1) as { entries: [string, string | null][] };
  const general = written.entries.find(([key]) => key === GENERAL_SETTINGS_KEY);
  // The startup preference goes back as it was stored: the write asks nothing of the OS.
  expect(JSON.parse(general![1]!)).toMatchObject({ whatsNewDialog: false, launchAtStartup: false });
  // No failure toast; the switch's own error still stands, in the app's words.
  expect(app.screen.queryByRole("status")).toBeNull();
  expect(app.screen.getByRole("alert").textContent).not.toContain("denied");
});

const tool = (state: "unavailable" | "absent" | "installed", onPath = true) => ({
  state,
  directory: state === "unavailable" ? null : "/home/ada/.local/bin",
  onPath,
});

test("the command-line tool is installed and removed from the panel", async () => {
  app.native.answer("desktop_startup_enabled", false);
  app.native.answer("command_line_tool_status", tool("absent"));
  await app.render(<GeneralPanel />);
  app.native.answer("command_line_tool_install", tool("installed"));
  await app.user.click(await app.screen.findByRole("button", { name: "Install" }));
  await app.screen.findByText(/Open a new terminal and enter ra --help/);
  // What macOS says over its password field.
  expect(app.native.callsTo("command_line_tool_install")).toEqual([
    { prompt: "ReadAware needs permission to install its command-line tool, ra." },
  ]);

  app.native.answer("command_line_tool_remove", tool("absent"));
  await app.user.click(app.screen.getByRole("button", { name: "Remove" }));
  await app.screen.findByRole("button", { name: "Install" });
});

test("a command-line tool the terminal does not find yet says where it is", async () => {
  app.native.answer("desktop_startup_enabled", false);
  app.native.answer("command_line_tool_status", tool("installed", false));
  await app.render(<GeneralPanel />);
  await app.screen.findByText(/^Installed in \/home\/ada\/\.local\/bin, .*PATH\.$/);
});

test("another program's `ra` is kept, and the panel says so", async () => {
  app.native.answer("desktop_startup_enabled", false);
  app.native.answer("command_line_tool_status", tool("absent"));
  await app.render(<GeneralPanel />);
  app.native.fail("command_line_tool_install", "command-line-tool/name-taken", "/usr/local/bin/ra belongs to another");
  await app.user.click(await app.screen.findByRole("button", { name: "Install" }));
  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Another command on this computer is already called ra.");
  await app.screen.findByRole("button", { name: "Install" });
});

test("a build without the command-line tool does not offer it", async () => {
  app.native.answer("desktop_startup_enabled", false);
  await app.render(<GeneralPanel />);
  await app.screen.findByRole("switch", { name: "Launch at startup" });
  expect(app.native.callsTo("command_line_tool_status")).toHaveLength(1);
  expect(app.screen.queryByText("Command-line tool")).toBeNull();
});

const PHONES = {
  "an iPhone": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
  "an Android phone": "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36",
};
for (const [phone, userAgent] of Object.entries(PHONES)) {
  test(`${phone} is offered only what it can do`, async () => {
    Object.defineProperty(app.window.navigator, "userAgent", { configurable: true, value: userAgent });
    await app.render(<GeneralPanel />);
    await app.screen.findByRole("switch", { name: WHATS_NEW });
    expect(app.screen.queryByText(/desktop/i)).toBeNull();
    // Nothing takes in a file another app hands over, and there is no window to close.
    for (const name of ["File associations", "Launch at startup", "Keep running in the background"])
      expect(app.screen.queryByRole("switch", { name })).toBeNull();
    // The App Store updates the iPhone's app.
    const updates = app.screen.queryByRole("switch", { name: "Automatically check for updates" });
    expect(updates !== null).toBe(phone === "an Android phone");
  });
}
