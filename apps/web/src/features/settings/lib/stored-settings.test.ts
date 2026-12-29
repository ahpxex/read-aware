/**
 * The device's stored settings, each field on its own: what a fresh install
 * starts with, that every choice the settings offer comes back as it was
 * saved, and that a value this build does not know (these records roam between
 * devices on different versions) reads as the default without taking the
 * fields next to it down.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { installFileGlobals, memoryStorage } from "@tests/helpers/file-globals";
import { LOCALES } from "@/i18n/config";
import { AI_PREFERENCES_KEY, DEFAULT_AI_PREFERENCES, getAIPreferences, saveAIPreferences } from "./ai-preferences";
import { APP_SETTINGS_KEY, getAppSettings, saveAppSettings } from "./app-settings";
import {
  CONTENT_TYPOGRAPHY_KEY,
  CONTENT_FONT_SIZES,
  getContentTypography,
  saveContentTypography,
} from "./content-typography";
import { GENERAL_SETTINGS_KEY, getGeneralSettings, saveGeneralSettings } from "./general-settings";
import { getReaderOverrides, READER_OVERRIDES_KEY, saveReaderOverrides } from "./reader-overrides";
import { getReaderPreferences, READER_PREFERENCES_KEY, saveReaderPreferences } from "./reader-settings";

const storage = new Map<string, string>();
installFileGlobals({ localStorage: memoryStorage(storage) });
beforeEach(() => storage.clear());

type Field = {
  /** What a fresh install reads. */
  fresh: unknown;
  /** Every other choice, or a spread of them where the choices are open-ended. */
  choices: readonly unknown[];
  junk: readonly unknown[];
};

const USER_FONT = `user:${"0a".repeat(32)}`;
const JUNK = [null, 0, 1, "", "airy", "constructor", {}, []];
const NOT_A_SWITCH = [null, 0, 1, "", "true", "false", {}];
const oneOf = (fresh: string | null, ...choices: unknown[]): Field => ({ fresh, choices, junk: JUNK });
const toggle = (fresh: boolean): Field => ({ fresh, choices: [!fresh], junk: NOT_A_SWITCH });

const GENERAL: Record<string, Field> = {
  startView: oneOf("shelf", "resume"),
  language: { fresh: null, choices: LOCALES, junk: [0, "", "tlh", "EN", {}] },
  crashPrompt: toggle(true),
  launchAtStartup: toggle(false),
  fileAssociations: toggle(true),
  autoUpdate: toggle(true),
  whatsNewDialog: toggle(true),
  receiveReminders: toggle(true),
  keepRunningInBackground: toggle(false),
  readingNotifications: toggle(true),
  readingDailySummary: toggle(true),
  readingWeeklyReview: toggle(true),
  readingIdleNudge: toggle(true),
  readingNotificationTime: {
    fresh: "21:00",
    choices: ["00:00", "07:05", "23:59"],
    junk: [null, 21, "", "24:00", "12:60", "9:00", "21:00:00"],
  },
};

const FONT_FAMILY_JUNK = [null, 0, "", "Georgia", "curated:", "system:", "user:abc", `user:${"0A".repeat(32)}`];
// Tests run without a touch screen, so the device-dependent defaults are the desktop's.
const READER: Record<string, Field> = {
  theme: {
    fresh: "auto",
    choices: ["light", "warm", "sepia", "dark", "plugin:night:owl"],
    junk: [null, 1, "", "beige"],
  },
  fontFamily: {
    fresh: "curated:inter",
    choices: ["curated:literata", "system:Georgia", "plugin:fonts:serif", USER_FONT],
    junk: FONT_FAMILY_JUNK,
  },
  fontSize: oneOf("medium", "xx-small", "x-small", "small", "large", "x-large", "xx-large", "xxx-large"),
  fontWeight: oneOf("regular", "light", "medium", "semibold", "bold", "extra-bold", "black"),
  lineSpacing: oneOf("comfortable", "compact", "relaxed"),
  paragraphSpacing: oneOf("normal", "tight", "loose"),
  pageMargins: oneOf("wide", "narrow", "slim", "medium"),
  textAlign: oneOf("book", "start", "justify"),
  textIndent: oneOf("book", "none", "two"),
  typographyMode: oneOf("preset", "custom"),
  readingMode: oneOf("paginated-double", "scroll", "paginated-single"),
  fixedLayoutReadingMode: oneOf("scroll", "paginated-single", "paginated-double"),
  fixedLayoutColor: oneOf("theme", "original"),
  scrollHeaderFooter: toggle(false),
};

const APP: Record<string, Field> = {
  theme: { fresh: "system", choices: ["light", "dark", "plugin:night:owl"], junk: [null, 1, "", "sepia", "plugin:"] },
  motion: oneOf("system", "reduced"),
  eink: oneOf("auto", "on", "off"),
};

const CONTENT: Record<string, Field> = {
  followReader: toggle(true),
  fontFamily: {
    fresh: null,
    choices: ["curated:literata", "system:Georgia", "plugin:fonts:serif", USER_FONT],
    junk: [0, "", "Georgia", "user:abc"],
  },
  fontSize: oneOf("medium", ...CONTENT_FONT_SIZES.filter((size) => size !== "medium")),
  lineSpacing: oneOf("comfortable", "compact", "relaxed"),
};

const AI: Record<string, Field> = {
  buildMemory: toggle(true),
  sendHighlightedText: toggle(true),
  sendSurroundingContext: toggle(true),
  followStreaming: toggle(false),
};

const BOOK = "book-1";
const surfaces: {
  name: string;
  key: string;
  fields: Record<string, Field>;
  read: () => object;
  save: (settings: never) => void;
  /** The record as the store holds it, from the settings it carries. */
  record?: (settings: object) => object;
}[] = [
  {
    name: "general settings",
    key: GENERAL_SETTINGS_KEY,
    fields: GENERAL,
    read: getGeneralSettings,
    save: saveGeneralSettings,
  },
  {
    name: "reading settings",
    key: READER_PREFERENCES_KEY,
    fields: READER,
    read: getReaderPreferences,
    save: saveReaderPreferences,
  },
  {
    name: "a book's own reading settings",
    key: READER_OVERRIDES_KEY,
    fields: READER,
    read: () => getReaderOverrides()[BOOK]!.settings,
    save: (settings: never) => saveReaderOverrides({ [BOOK]: { scope: "book", settings } }),
    record: (settings) => ({ [BOOK]: { scope: "book", settings } }),
  },
  { name: "appearance", key: APP_SETTINGS_KEY, fields: APP, read: getAppSettings, save: saveAppSettings },
  {
    name: "content type",
    key: CONTENT_TYPOGRAPHY_KEY,
    fields: CONTENT,
    read: getContentTypography,
    save: saveContentTypography,
  },
  { name: "AI preferences", key: AI_PREFERENCES_KEY, fields: AI, read: getAIPreferences, save: saveAIPreferences },
];

for (const { name, key, fields, read, save, record = (settings: object) => settings } of surfaces) {
  describe(name, () => {
    const fresh = Object.fromEntries(Object.entries(fields).map(([field, { fresh }]) => [field, fresh]));
    const stored = (settings: object) => storage.set(key, JSON.stringify(record(settings)));

    test("an empty record reads as a fresh install", () => {
      stored({});
      expect(read()).toMatchObject(fresh);
    });

    for (const [field, { fresh: initial, choices, junk }] of Object.entries(fields)) {
      test(`${field}: every choice comes back as saved, and changes nothing else`, () => {
        for (const choice of [...choices, initial]) {
          save({ ...read0(), [field]: choice } as never);
          expect(read()).toMatchObject({ ...fresh, [field]: choice });
        }
      });

      test(`${field}: a value this build does not know reads as the default`, () => {
        const others = Object.fromEntries(
          Object.entries(fields)
            .filter(([other]) => other !== field)
            .map(([other, { choices }]) => [other, choices[0]]),
        );
        for (const value of junk) {
          stored({ ...others, [field]: value });
          expect(read(), JSON.stringify(value)).toMatchObject({ ...others, [field]: initial });
        }
      });
    }

    /** The settings of a fresh install, as the screen would edit them. */
    function read0(): object {
      stored({});
      return read();
    }
  });
}

test("with nothing stored, or a record that is not one, every surface reads its defaults", () => {
  for (const raw of [null, "", "{", "null", "7", '"text"', "[]"]) {
    storage.clear();
    if (raw !== null) for (const { key } of surfaces) storage.set(key, raw);
    for (const { name, fields, read } of surfaces) {
      if (name === "a book's own reading settings") expect(getReaderOverrides()).toEqual({});
      else
        expect(read(), `${name} from ${raw}`).toMatchObject(
          Object.fromEntries(Object.entries(fields).map(([field, { fresh }]) => [field, fresh])),
        );
    }
  }
});

describe("AI features", () => {
  const keys = ["explainSelection", "defineTerm", "translate", "summarizeChapter", "askConversation"] as const;

  test("each is on until the reader turns it off, and stays off by itself", () => {
    expect(getAIPreferences().features).toEqual(Object.fromEntries(keys.map((key) => [key, true])) as never);
    for (const key of keys) {
      saveAIPreferences({ ...DEFAULT_AI_PREFERENCES, features: { ...DEFAULT_AI_PREFERENCES.features, [key]: false } });
      expect(getAIPreferences().features).toEqual({ ...DEFAULT_AI_PREFERENCES.features, [key]: false });
    }
  });

  test("a feature stored as anything but a switch, or unknown here, is left at its default", () => {
    storage.set(AI_PREFERENCES_KEY, JSON.stringify({ features: { translate: "false", defineTerm: 0, dream: true } }));
    expect(getAIPreferences().features).toEqual(DEFAULT_AI_PREFERENCES.features);
    storage.set(AI_PREFERENCES_KEY, JSON.stringify({ features: "all" }));
    expect(getAIPreferences().features).toEqual(DEFAULT_AI_PREFERENCES.features);
  });
});

describe("reading settings from earlier versions", () => {
  const read = (settings: object) => {
    storage.set(READER_PREFERENCES_KEY, JSON.stringify(settings));
    return getReaderPreferences();
  };

  test("a size stored in pixels maps to the tier it was", () => {
    const tiers = {
      13: "xx-small",
      14: "x-small",
      15: "small",
      16: "small",
      17: "medium",
      18: "medium",
      19: "large",
      20: "large",
      21: "x-large",
      24: "xx-large",
      28: "xxx-large",
    } as const;
    for (const [px, tier] of Object.entries(tiers)) expect(read({ fontSize: px }).fontSize).toBe(tier);
    expect(read({ fontSize: "22" }).fontSize).toBe("medium");
  });

  test("the sans and serif presets map to the fonts that replaced them", () => {
    expect(read({ fontFamily: "sans" }).fontFamily).toBe("curated:inter");
    expect(read({ fontFamily: "serif" }).fontFamily).toBe("curated:literata");
  });
});

describe("fonts remembered by language", () => {
  const read = (languageFonts: unknown) => {
    storage.set(READER_PREFERENCES_KEY, JSON.stringify({ languageFonts }));
    return getReaderPreferences().languageFonts;
  };

  test("keep each language's font and weight, junk within one reading as the default", () => {
    expect(
      read({
        ja: { fontFamily: "system:Hiragino", fontWeight: "bold" },
        und: { fontFamily: "curated:literata", fontWeight: "heavy" },
        fr: null,
        de: [],
        "": { fontFamily: "curated:literata", fontWeight: "bold" },
      }),
    ).toEqual({
      ja: { fontFamily: "system:Hiragino", fontWeight: "bold" },
      und: { fontFamily: "curated:literata", fontWeight: "regular" },
    });
    for (const junk of [null, [], "ja", {}, { fr: 3 }]) expect(read(junk)).toBeUndefined();
  });

  test("belong to the global settings only: a book's own settings never carry them", () => {
    const settings = { languageFonts: { ja: { fontFamily: "system:Hiragino", fontWeight: "bold" } } };
    storage.set(READER_OVERRIDES_KEY, JSON.stringify({ [BOOK]: { scope: "book", settings } }));
    expect(getReaderOverrides()[BOOK]!.settings).not.toHaveProperty("languageFonts");
  });
});

test("a book follows the global settings unless its record says otherwise, keeping its own for later", () => {
  storage.set(
    READER_OVERRIDES_KEY,
    JSON.stringify({
      own: { scope: "book", settings: { fontSize: "large" } },
      paused: { scope: "global", settings: { fontSize: "large" } },
      unknown: { scope: "shelf", settings: { fontSize: "large" } },
      bare: {},
      broken: null,
      text: "book",
    }),
  );
  const overrides = getReaderOverrides();
  expect(Object.entries(overrides).map(([id, { scope, settings }]) => [id, scope, settings.fontSize])).toEqual([
    ["own", "book", "large"],
    ["paused", "global", "large"],
    ["unknown", "global", "large"],
    ["bare", "global", "medium"],
  ]);
});
