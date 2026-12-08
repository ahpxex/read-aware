import { afterEach, describe, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { installFileGlobals, memoryStorage } from "../../../../tests/helpers/file-globals";
import type { RegisteredSelectionAction, SelectionActionInput } from "./plugin-types";

const storage = new Map<string, string>();
installFileGlobals({ localStorage: memoryStorage(storage) });

const { getLookupSource, LOOKUP_SOURCE_KV_KEY, rememberLookupSource, runSelectionAction } = await import(
  "./lookup-source"
);
const { pluginDialogAtom } = await import("../state/plugin-store");
const store = getDefaultStore();

const input: SelectionActionInput = {
  text: "ineffable",
  cfiRange: null,
  range: null,
  chapterHref: null,
  book: { id: "book", title: "Book", author: "Author" },
  source: "selection",
};

function action(role: "lookup" | undefined, runs: string[]): RegisteredSelectionAction {
  return {
    key: `dictionary/${role ?? "other"}`,
    pluginId: "dictionary",
    pluginName: "Dictionary",
    id: role ?? "other",
    title: "Look up",
    icon: "book-bookmark",
    role,
    presentation: "dialog",
    run: () => {
      runs.push("plugin");
      return new Promise(() => {});
    },
  } as RegisteredSelectionAction;
}

afterEach(() => {
  store.set(pluginDialogAtom, null);
  storage.clear();
});

describe("the Look up entry", () => {
  test("opens the plugin's dialog first, offering the system dictionary", () => {
    const runs: string[] = [];
    runSelectionAction(action("lookup", runs), input, () => runs.push("system"));
    expect(runs).toEqual(["plugin"]);
    expect(store.get(pluginDialogAtom)?.lookup).toBeDefined();
  });

  test("switching to the system dictionary in the dialog is remembered for the next lookup", () => {
    const runs: string[] = [];
    const lookup = action("lookup", runs);
    runSelectionAction(lookup, input, () => runs.push("system"));
    store.get(pluginDialogAtom)?.lookup?.openSystem();
    expect(runs).toEqual(["plugin", "system"]);
    expect(storage.get(LOOKUP_SOURCE_KV_KEY)).toBe("system");

    store.set(pluginDialogAtom, null);
    runSelectionAction(lookup, input, () => runs.push("system"));
    expect(runs).toEqual(["plugin", "system", "system"]);
    expect(store.get(pluginDialogAtom)).toBeNull();
  });

  test("choosing the plugin again brings its dialog back", () => {
    const runs: string[] = [];
    rememberLookupSource("system");
    rememberLookupSource("plugin");
    expect(getLookupSource()).toBe("plugin");
    expect(storage.has(LOOKUP_SOURCE_KV_KEY)).toBe(false);
    runSelectionAction(action("lookup", runs), input, () => runs.push("system"));
    expect(runs).toEqual(["plugin"]);
  });

  test("without a system dictionary the plugin answers whatever was remembered, with no switch", () => {
    const runs: string[] = [];
    rememberLookupSource("system");
    runSelectionAction(action("lookup", runs), input, null);
    expect(runs).toEqual(["plugin"]);
    expect(store.get(pluginDialogAtom)?.lookup).toBeUndefined();
  });

  test("other selection actions never consult the lookup source", () => {
    const runs: string[] = [];
    rememberLookupSource("system");
    runSelectionAction(action(undefined, runs), input, () => runs.push("system"));
    expect(runs).toEqual(["plugin"]);
    expect(store.get(pluginDialogAtom)?.lookup).toBeUndefined();
  });
});
