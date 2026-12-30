/** Settings → About as the desktop app runs it, with only the native side answered. */
import { afterEach, beforeEach, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { DEFAULT_GENERAL_SETTINGS, GENERAL_SETTINGS_KEY } from "../lib/general-settings";
import { AboutPanel } from "./AboutPanel";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  await seedLocalKV({ [GENERAL_SETTINGS_KEY]: JSON.stringify({ ...DEFAULT_GENERAL_SETTINGS, language: "en" }) });
  app.native.answer("plugin:app|version", "0.7.1");
});
afterEach(() => app.cleanup());

test("the version that runs is named, and whether a crash asks for a report is chosen beside the reports", async () => {
  await app.render(<AboutPanel />);
  await app.screen.findByText(/^0\.7\.1/);

  // Its updates are looked for right under it.
  app.screen.getByRole("button", { name: "Check for updates" });

  app.native.answer("desktop_startup_enabled", false);
  const crash = { name: "Ask to send a report after a crash" };
  await app.user.click(app.screen.getByRole("switch", { ...crash, checked: true }));
  await app.screen.findByRole("switch", { ...crash, checked: false });
});
