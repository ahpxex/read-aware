/**
 * The small records this device keeps outside the settings page: rebound
 * shortcuts, the mark colour used last, each book's language and the look to
 * boot with. Each comes back as it was saved, and one that can't be read
 * costs only itself.
 */
import { beforeEach, expect, test } from "bun:test";
import { installFileGlobals, memoryStorage } from "@tests/helpers/file-globals";
import {
  DEFAULT_COLOR_KEY,
  getDefaultMarkColor,
  MARK_COLORS,
  setDefaultMarkColor,
} from "@/features/annotations/lib/annotation-prefs";
import { getAppSkinSnapshot } from "./app-skin";
import { getReaderBookLanguages, READER_LANGUAGES_KEY, rememberReaderBookLanguage } from "./reader-languages";
import { getShortcutBindings, SHORTCUT_BINDINGS_KEY } from "./shortcut-bindings";

const storage = new Map<string, string>();
installFileGlobals({ localStorage: memoryStorage(storage) });
beforeEach(() => storage.clear());
const store = (key: string, value: unknown) =>
  storage.set(key, typeof value === "string" ? value : JSON.stringify(value));

test("rebound shortcuts come back, and a record this build can't use costs no other", () => {
  expect(getShortcutBindings()).toEqual({});
  const search = { mod: true, shift: true, key: "f" };
  store(SHORTCUT_BINDINGS_KEY, { search });
  expect(getShortcutBindings()).toEqual({ search });

  for (const unknown of ["constructor", "toString", "__proto__", "removed"]) {
    store(SHORTCUT_BINDINGS_KEY, `{"search":${JSON.stringify(search)},"${unknown}":{"key":"x"}}`);
    expect(getShortcutBindings()).toEqual({ search });
  }
  for (const chord of [null, "f", {}, { key: 1 }, { mod: true }]) {
    store(SHORTCUT_BINDINGS_KEY, { search, settings: chord });
    expect(getShortcutBindings()).toEqual({ search });
  }
  for (const junk of ["{", "null", "3", "[]"]) {
    store(SHORTCUT_BINDINGS_KEY, junk);
    expect(getShortcutBindings()).toEqual({});
  }
});

test("new marks take the colour used last, or yellow", async () => {
  expect(getDefaultMarkColor()).toBe("yellow");
  for (const color of MARK_COLORS) {
    await setDefaultMarkColor(color);
    expect(getDefaultMarkColor()).toBe(color);
  }
  for (const junk of ["", "red", '"blue"', "constructor"]) {
    store(DEFAULT_COLOR_KEY, junk);
    expect(getDefaultMarkColor()).toBe("yellow");
  }
});

test("a book's language is remembered as the language alone, and unknown when it has none", () => {
  expect(getReaderBookLanguages()).toEqual({});
  rememberReaderBookLanguage("walden", "en-US", "system");
  rememberReaderBookLanguage("journey", "zh_Hant", "system");
  rememberReaderBookLanguage("codex", "?", "system");
  expect(getReaderBookLanguages()).toEqual({ walden: "en", journey: "zh", codex: "und" });
  rememberReaderBookLanguage("walden", "fr", "system");
  expect(getReaderBookLanguages()).toEqual({ walden: "fr", journey: "zh", codex: "und" });
  // From another build: what it says is held to the same form.
  store(READER_LANGUAGES_KEY, { walden: "de-AT", journey: 3 });
  expect(getReaderBookLanguages()).toEqual({ walden: "de", journey: "und" });
  for (const junk of ["{", "null", "[]", '"en"']) {
    store(READER_LANGUAGES_KEY, junk);
    expect(getReaderBookLanguages()).toEqual({});
  }
});

test("the look to boot with is used whole or not at all", () => {
  const key = "read-aware-app-skin";
  const skin = { ref: "plugin:editorial:dusk", polarity: "dark", css: ":root{}" };
  expect(getAppSkinSnapshot()).toBeNull();
  for (const polarity of ["dark", "light"] as const) {
    store(key, { ...skin, polarity, later: true });
    expect(getAppSkinSnapshot()).toEqual({ ...skin, polarity });
  }
  for (const broken of [{ ref: 1 }, { polarity: "auto" }, { polarity: undefined }, { css: null }]) {
    store(key, { ...skin, ...broken });
    expect(getAppSkinSnapshot()).toBeNull();
  }
  for (const junk of ["{", "null", "[]"]) {
    store(key, junk);
    expect(getAppSkinSnapshot()).toBeNull();
  }
});
