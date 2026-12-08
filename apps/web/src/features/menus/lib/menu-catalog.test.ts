import { describe, expect, test } from "bun:test";
import type { TextServices } from "../../../platform/text-services";
import { knownSurfaceItems, menuCatalog, resolvedSurfaceLayout, type MenuSources } from "./menu-catalog";
import { CORE_MENU_DEFAULTS, CORE_OVERFLOW_DEFAULTS, type MenuConfig } from "../state/menu-config";

const NO_TEXT_SERVICES: TextServices = { lookUp: false, share: false, apps: [] };

function sources(textServices: TextServices = NO_TEXT_SERVICES): MenuSources {
  return { headerActions: [], selectionActions: [], textUnitReaderMode: null, textServices };
}

const dictionary = {
  package: "com.example.dict",
  activity: "com.example.dict.Lookup",
  label: "Pocket Dictionary",
  icon: null,
};

function defaultConfig(): MenuConfig {
  const layout = (surface: keyof MenuConfig) => ({
    visible: [...CORE_MENU_DEFAULTS[surface]],
    overflow: [...CORE_OVERFLOW_DEFAULTS[surface]],
  });
  return {
    primaryNav: layout("primaryNav"),
    shelfHeader: layout("shelfHeader"),
    readerHeader: layout("readerHeader"),
    readerToolbar: layout("readerToolbar"),
    selection: layout("selection"),
  };
}

describe("selection menu text services", () => {
  test("a host without text services knows neither Look Up nor Share", () => {
    const known = menuCatalog(sources()).known.selection;
    expect(known).not.toContain("core:lookUp");
    expect(known).not.toContain("core:share");
  });

  test("Look Up is known where the system dictionary is, and shows by default", () => {
    const withLookUp = sources({ ...NO_TEXT_SERVICES, lookUp: true });
    expect(menuCatalog(withLookUp).known.selection).toContain("core:lookUp");
    expect(resolvedSurfaceLayout("selection", defaultConfig(), withLookUp).visible).toContain("core:lookUp");
  });

  test("where a lookup plugin shows its entry, Look Up is that entry's other source, not a second item", () => {
    const lookupAction = {
      key: "dictionary/lookup-save",
      pluginId: "dictionary",
      pluginName: "Dictionary",
      id: "lookup-save",
      title: "Look up",
      icon: "book-bookmark",
      role: "lookup",
      presentation: "dialog",
      run: () => undefined,
    } as MenuSources["selectionActions"][number];
    const both: MenuSources = {
      ...sources({ ...NO_TEXT_SERVICES, lookUp: true }),
      selectionActions: [lookupAction],
    };
    const known = menuCatalog(both).known.selection;
    expect(known).toContain("plugin:dictionary/lookup-save");
    expect(known).not.toContain("core:lookUp");

    const hidden = {
      ...both,
      selectionActions: [{ ...lookupAction, state: { revision: 1, visible: false, enabled: true } }],
    };
    expect(menuCatalog(hidden).known.selection).toContain("core:lookUp");
  });

  test("Share and the text apps start in the overflow, and the apps are named as the system names them", () => {
    const android = sources({ lookUp: false, share: true, apps: [dictionary] });
    const appId = "textapp:com.example.dict/com.example.dict.Lookup";
    const layout = resolvedSurfaceLayout("selection", defaultConfig(), android);
    expect(layout.overflow).toEqual(expect.arrayContaining(["core:share", appId]));
    expect(layout.visible).not.toContain(appId);
    expect(knownSurfaceItems("selection", android).find((item) => item.id === appId)).toEqual({
      id: appId,
      label: "Pocket Dictionary",
      source: "system",
    });
  });

  test("text apps belong to the selection menu only", () => {
    const android = sources({ lookUp: false, share: true, apps: [dictionary] });
    const catalog = menuCatalog(android);
    for (const surface of ["shelfHeader", "readerHeader", "readerToolbar"] as const) {
      expect(catalog.known[surface].some((id) => id.startsWith("textapp:"))).toBe(false);
    }
  });

  test("an app placed visible keeps its slot after it is uninstalled and back", () => {
    const appId = "textapp:com.example.dict/com.example.dict.Lookup";
    const config = defaultConfig();
    config.selection = { visible: ["core:copy", appId], overflow: [] };
    expect(resolvedSurfaceLayout("selection", config, sources()).visible).not.toContain(appId);
    expect(
      resolvedSurfaceLayout("selection", config, sources({ lookUp: false, share: true, apps: [dictionary] })).visible,
    ).toEqual(["core:copy", appId, "core:highlight", "core:underline", "core:addNote", "core:askAI"]);
  });
});
