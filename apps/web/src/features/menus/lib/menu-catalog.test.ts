import { describe, expect, test } from "bun:test";
import type { TextServices } from "@/platform/text-services";
import { knownSurfaceItems, menuCatalog, resolvedSurfaceLayout, type MenuSources } from "./menu-catalog";
import { defaultMenuConfig, MENU_SURFACES } from "../state/menu-config";

const NO_TEXT_SERVICES: TextServices = { lookUp: false, share: false, apps: [] };

function sources(textServices: TextServices = NO_TEXT_SERVICES): MenuSources {
  return {
    headerActions: [],
    selectionActions: [],
    composerActions: [],
    textUnitReaderMode: null,
    textServices,
    questions: [],
  };
}

const dictionary = {
  package: "com.example.dict",
  activity: "com.example.dict.Lookup",
  label: "Pocket Dictionary",
  icon: null,
};

test("saved questions are the selection menu's and the chats', start out of sight and carry the reader's name for them", () => {
  const question = {
    id: "q1",
    name: "Quiz me",
    label: "Quiz me",
    text: "Ask me three questions about this.",
    createdAt: "2026-12-30T00:00:00.000Z",
  };
  const withQuestion = { ...sources(), questions: [question] };
  const { known } = menuCatalog(withQuestion);
  const holding = MENU_SURFACES.filter((surface) => known[surface].includes("question:q1"));
  expect(holding).toEqual(["agentComposer", "selection", "readerComposer"]);
  for (const surface of holding)
    expect(resolvedSurfaceLayout(surface, defaultMenuConfig(), withQuestion).overflow).toContain("question:q1");
  expect(knownSurfaceItems("selection", withQuestion).find((item) => item.id === "question:q1")).toEqual({
    id: "question:q1",
    label: "Quiz me",
    source: "user",
  });
});

describe("selection menu text services", () => {
  test("a host without text services knows neither Look Up nor Share", () => {
    const known = menuCatalog(sources()).known.selection;
    expect(known).not.toContain("core:lookUp");
    expect(known).not.toContain("core:share");
  });

  test("Look Up is known where the system dictionary is, and shows by default", () => {
    const withLookUp = sources({ ...NO_TEXT_SERVICES, lookUp: true });
    expect(menuCatalog(withLookUp).known.selection).toContain("core:lookUp");
    expect(resolvedSurfaceLayout("selection", defaultMenuConfig(), withLookUp).visible).toContain("core:lookUp");
  });

  test("Share and the text apps start in the overflow, and the apps are named as the system names them", () => {
    const android = sources({ lookUp: false, share: true, apps: [dictionary] });
    const appId = "textapp:com.example.dict/com.example.dict.Lookup";
    const layout = resolvedSurfaceLayout("selection", defaultMenuConfig(), android);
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
    const config = defaultMenuConfig();
    config.selection = { visible: ["core:copy", appId], overflow: [] };
    expect(resolvedSurfaceLayout("selection", config, sources()).visible).not.toContain(appId);
    expect(
      resolvedSurfaceLayout("selection", config, sources({ lookUp: false, share: true, apps: [dictionary] })).visible,
    ).toEqual(["core:copy", appId, "core:highlight", "core:underline", "core:addNote", "core:askAI"]);
  });
});

test("what a plugin offers at a message field is an item of the chats it is for, out of sight at first", () => {
  const action = (id: string, chats?: Array<"global" | "book">) =>
    ({ key: `ideas.${id}`, pluginId: "ideas", pluginName: "Ideas", id, title: id, chats, run: () => null }) as never;
  const withActions = { ...sources(), composerActions: [action("both"), action("book", ["book"])] };
  const { known } = menuCatalog(withActions);
  const holding = (id: string) => MENU_SURFACES.filter((surface) => known[surface].includes(id));
  expect(holding("plugin:ideas.both")).toEqual(["agentComposer", "readerComposer"]);
  expect(holding("plugin:ideas.book")).toEqual(["readerComposer"]);
  expect(resolvedSurfaceLayout("agentComposer", defaultMenuConfig(), withActions).overflow).toEqual([
    "core:image",
    "plugin:ideas.both",
  ]);
  expect(knownSurfaceItems("readerComposer", withActions).at(-1)).toEqual({
    id: "plugin:ideas.book",
    label: "book",
    source: "plugin",
    pluginName: "Ideas",
  });
});
