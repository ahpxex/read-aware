import { describe, expect, it } from "bun:test";
import type { SettingsSectionId } from "@/state/ui";
import {
  hasSettingsPage,
  isForwardSettingsMove,
  isSettingsSubpage,
  parentSettingsSection,
  railSettingsEntries,
  railSettingsSection,
  resolveSettingsSection,
  settingsLocationSection,
  settingsPageTarget,
  type SettingsPages,
} from "./settings-navigation";

const pages: SettingsPages = {
  core: ["general", "reading", "ai", "plugins", "appearance", "about"],
  plugins: new Set<SettingsSectionId>(["plugin:webdav-sync", "plugin:tts"]),
  pinned: [],
  reminders: null,
};

describe("settings navigation", () => {
  it("keeps a present page, core or plugin", () => {
    expect(resolveSettingsSection(pages, "ai")).toBe("ai");
    expect(resolveSettingsSection(pages, "plugin:tts")).toBe("plugin:tts");
    expect(hasSettingsPage(pages, "plugin:tts")).toBe(true);
  });

  it("falls back to Plugins when a plugin page goes away", () => {
    const disabled: SettingsPages = { ...pages, plugins: new Set<SettingsSectionId>(["plugin:webdav-sync"]) };
    expect(hasSettingsPage(disabled, "plugin:tts")).toBe(false);
    expect(resolveSettingsSection(disabled, "plugin:tts")).toBe("plugins");
  });

  it("falls back to the first core section for a section this platform lacks", () => {
    expect(hasSettingsPage(pages, "shortcuts")).toBe(false);
    expect(resolveSettingsSection(pages, "shortcuts")).toBe("general");
  });

  it("nests plugin pages under Plugins and keeps core sections top-level", () => {
    expect(parentSettingsSection(pages, "plugin:tts")).toBe("plugins");
    expect(parentSettingsSection(pages, "plugins")).toBeNull();
    expect(railSettingsSection(pages, "plugin:tts")).toBe("plugins");
    expect(railSettingsSection(pages, "about")).toBe("about");
  });

  it("reads into a plugin page as forward and back up to Plugins as backward", () => {
    expect(isForwardSettingsMove(pages, "plugins", "plugin:tts")).toBe(true);
    expect(isForwardSettingsMove(pages, "plugin:tts", "plugins")).toBe(false);
    // Rail order still decides between top-level sections, from a sub-page too.
    expect(isForwardSettingsMove(pages, "plugin:tts", "appearance")).toBe(true);
    expect(isForwardSettingsMove(pages, "plugin:tts", "ai")).toBe(false);
  });

  it("keeps the pages under a core section with it, one level down", () => {
    expect(isSettingsSubpage("ai/webSearch")).toBe(true);
    expect(isSettingsSubpage("ai")).toBe(false);
    expect(settingsLocationSection("ai/webSearch")).toBe("ai");
    expect(settingsLocationSection("plugin:tts")).toBe("plugin:tts");
    expect(resolveSettingsSection(pages, "ai/webSearch")).toBe("ai/webSearch");
    expect(parentSettingsSection(pages, "ai/webSearch")).toBe("ai");
    expect(railSettingsSection(pages, "about/diagnostics")).toBe("about");
    expect(isForwardSettingsMove(pages, "ai", "ai/webSearch")).toBe(true);
    expect(isForwardSettingsMove(pages, "ai/webSearch", "ai")).toBe(false);
    expect(isForwardSettingsMove(pages, "ai/webSearch", "about")).toBe(true);
    // A section this platform lacks takes its pages with it.
    expect(hasSettingsPage(pages, "menus/shelfHeader")).toBe(false);
    expect(resolveSettingsSection(pages, "menus/shelfHeader")).toBe("general");
  });

  it("names the reminders provider's page by `reminders`, and Plugins while none provides them", () => {
    const provided: SettingsPages = {
      ...pages,
      plugins: new Set<SettingsSectionId>([...pages.plugins, "plugin:reminders"]),
      reminders: "plugin:reminders",
    };
    expect(settingsPageTarget(provided, "reminders")).toBe("plugin:reminders");
    expect(resolveSettingsSection(provided, "reminders")).toBe("plugin:reminders");
    expect(parentSettingsSection(provided, resolveSettingsSection(provided, "reminders"))).toBe("plugins");
    expect(settingsPageTarget(pages, "reminders")).toBe("plugins");
    expect(resolveSettingsSection(pages, "reminders")).toBe("plugins");
    expect(settingsPageTarget(pages, "ai")).toBe("ai");
  });

  describe("with a plugin page pinned", () => {
    const pinned: SettingsPages = { ...pages, pinned: ["plugin:tts"] };

    it("lists the pinned page after the core sections, at the top level", () => {
      expect(railSettingsEntries(pinned)).toEqual([...pages.core, "plugin:tts"]);
      expect(parentSettingsSection(pinned, "plugin:tts")).toBeNull();
      expect(railSettingsSection(pinned, "plugin:tts")).toBe("plugin:tts");
      // An unpinned plugin page stays under Plugins.
      expect(parentSettingsSection(pinned, "plugin:webdav-sync")).toBe("plugins");
    });

    it("orders moves by the rail, the pinned group last", () => {
      expect(isForwardSettingsMove(pinned, "about", "plugin:tts")).toBe(true);
      expect(isForwardSettingsMove(pinned, "plugin:tts", "general")).toBe(false);
      // Plugins' own nested page still sits just after Plugins.
      expect(isForwardSettingsMove(pinned, "plugin:webdav-sync", "plugin:tts")).toBe(true);
    });
  });
});
