/** What the app's search knows of the settings: every row by the name its page shows, at a page that exists. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { READING_TABS } from "@/state/settings-location";
import { SETTINGS_SUBPAGES } from "../lib/settings-navigation";
import { OWN_SETTINGS } from "../lib/settings-entries";
import { installedPluginsAtom, type InstalledPlugin } from "@/features/plugins";
import { useSettingsEntries, type SettingsEntry } from "./useSettingsEntries";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => {
  getDefaultStore().set(installedPluginsAtom, []);
  return app.cleanup();
});

async function entries(): Promise<SettingsEntry[]> {
  let found: SettingsEntry[] = [];
  function Probe() {
    found = useSettingsEntries();
    return null;
  }
  await app.render(<Probe />);
  return found;
}

test("every row has the name of its page, and no two the same id", async () => {
  const found = await entries();
  const catalogKey = /^[a-zA-Z]+[:.]|\.[a-z]+\./;
  for (const entry of found) expect(entry.label).not.toMatch(catalogKey);
  expect(new Set(found.map((entry) => entry.id)).size).toBe(found.length);
  expect(found.find((entry) => entry.label === "Page Color")).toEqual(
    expect.objectContaining({ page: "Reading", at: { page: "reading", tab: "page" } }),
  );
  expect(found.find((entry) => entry.label === "Saved questions")).toEqual(
    expect.objectContaining({ page: "AI", at: "ai/questions" }),
  );
});

test("a row is on a page or a tab there is", () => {
  const pages = new Set([
    "general",
    "appearance",
    "ai",
    "account",
    "dataSync",
    "about",
    ...Object.entries(SETTINGS_SUBPAGES).flatMap(([section, names]) => names.map((name) => `${section}/${name}`)),
  ]);
  for (const { at } of OWN_SETTINGS)
    expect(typeof at === "string" ? pages.has(at) : READING_TABS.includes(at.tab)).toBe(true);
});

test("a plugin's page and what it declares are found under its name", async () => {
  const manifest = {
    id: "dictionary",
    name: "Dictionary",
    settings: [{ kind: "toggle", id: "glance", label: { default: "Show right away" }, value: false }],
  };
  getDefaultStore().set(installedPluginsAtom, [
    { manifest, enabled: true, builtin: true } as unknown as InstalledPlugin,
  ]);
  const found = (await entries()).filter((entry) => entry.at === "plugin:dictionary");
  expect(found.map(({ label, page }) => [label, page])).toEqual([
    ["Dictionary", "Plugins"],
    ["Show right away", "Dictionary"],
  ]);
});
