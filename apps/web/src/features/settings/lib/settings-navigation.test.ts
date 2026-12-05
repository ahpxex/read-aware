import { describe, expect, it } from "bun:test";
import type { SettingsSectionId } from "../../../state/ui";
import {
  hasSettingsPage,
  isForwardSettingsMove,
  parentSettingsSection,
  railSettingsSection,
  resolveSettingsSection,
  type SettingsPages,
} from "./settings-navigation";

const pages: SettingsPages = {
  core: ["general", "reading", "ai", "plugins", "appearance", "about"],
  plugins: new Set<SettingsSectionId>(["plugin:webdav-sync", "plugin:tts"]),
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
    expect(parentSettingsSection("plugin:tts")).toBe("plugins");
    expect(parentSettingsSection("plugins")).toBeNull();
    expect(railSettingsSection("plugin:tts")).toBe("plugins");
    expect(railSettingsSection("about")).toBe("about");
  });

  it("reads into a plugin page as forward and back up to Plugins as backward", () => {
    expect(isForwardSettingsMove(pages, "plugins", "plugin:tts")).toBe(true);
    expect(isForwardSettingsMove(pages, "plugin:tts", "plugins")).toBe(false);
    // Rail order still decides between top-level sections, from a sub-page too.
    expect(isForwardSettingsMove(pages, "plugin:tts", "appearance")).toBe(true);
    expect(isForwardSettingsMove(pages, "plugin:tts", "ai")).toBe(false);
  });
});
