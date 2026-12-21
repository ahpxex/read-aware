import { actorCause, assertReactionAllowed, causalActor, eventCause, reactionActor } from "@/platform/domain-actor";
import { installFileGlobals, memoryStorage } from "@tests/helpers/file-globals";
import { onAppEvent } from "@/platform/app-events";
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { PluginManifest } from "./plugin-types";

const storage = new Map<string, string>();
installFileGlobals({ localStorage: memoryStorage(storage) });

import { buildPluginSettingsView, readPluginSettingsValues, writePluginSettingsValues } from "./plugin-settings";
import { parseManifestJson } from "./manifest";
import { initI18n } from "@/i18n";

const manifest: PluginManifest = {
  id: "settings-test",
  name: "Settings Test",
  version: "1.0.0",
  schemaVersion: 1,
  requires: {},
  settings: [
    { kind: "text", id: "endpoint", label: "Endpoint", value: "https://example.com" },
    { kind: "toggle", id: "enabled", label: "Enabled", value: true },
  ],
};

beforeEach(() => storage.clear());

describe("plugin settings", () => {
  test("builds a reactive form and persists its complete value object", async () => {
    const view = buildPluginSettingsView(manifest);

    expect(view?.submitMode).toBe("change");
    await view?.onSubmit({ endpoint: "https://reader.example", enabled: false });

    expect(readPluginSettingsValues(manifest.id)).toEqual({
      endpoint: "https://reader.example",
      enabled: false,
    });
  });

  test("prefills the reactive form from stored values", async () => {
    await buildPluginSettingsView(manifest)?.onSubmit({
      endpoint: "https://saved.example",
      enabled: false,
    });

    const view = buildPluginSettingsView(manifest);
    expect(view?.fields).toEqual([
      {
        kind: "text",
        id: "endpoint",
        label: "Endpoint",
        value: "https://saved.example",
      },
      {
        kind: "toggle",
        id: "enabled",
        label: "Enabled",
        value: false,
      },
    ]);
  });
});

describe("number settings fields", () => {
  const bounded: PluginManifest = {
    ...manifest,
    settings: [{ kind: "number", id: "wordsPerMinute", label: "Speed", value: 230, min: 50, max: 2000 }],
  };

  beforeAll(() => initI18n("en"));

  test("the settings page refuses values outside the declared bounds without writing", async () => {
    const view = buildPluginSettingsView(bounded)!;
    for (const value of [0, 49, 2001]) {
      expect(await view.onSubmit({ wordsPerMinute: value }), String(value)).toEqual({
        fieldErrors: { wordsPerMinute: "Enter a number from 50 to 2000." },
      });
    }
    expect(await view.onSubmit({ wordsPerMinute: Number.NaN })).toEqual({
      fieldErrors: { wordsPerMinute: "Enter a number." },
    });
    expect(readPluginSettingsValues(bounded.id)).toEqual({});
  });

  test("values at and within the bounds are stored as numbers", async () => {
    const view = buildPluginSettingsView(bounded)!;
    for (const value of [50, 2000, 300]) {
      expect(await view.onSubmit({ wordsPerMinute: value })).toBeUndefined();
      expect(readPluginSettingsValues(bounded.id)).toEqual({ wordsPerMinute: value });
    }
  });
});

describe("time settings fields", () => {
  const base = {
    id: "time-test",
    name: "Time Test",
    version: "1.0.0",
    schemaVersion: 1,
    requires: {},
    settings: [{ kind: "time", id: "start", label: "Starts at", value: "07:00" }],
  };

  test("a declared 24-hour value survives manifest validation", () => {
    const parsed = parseManifestJson(JSON.stringify(base));
    expect(parsed.settings?.[0]).toMatchObject({ kind: "time", value: "07:00" });
  });

  test("anything that is not a 24-hour HH:MM is rejected at install", () => {
    for (const value of ["7:00", "7pm", "24:00", "07:60", "0700", ""]) {
      const manifest = { ...base, settings: [{ ...base.settings[0], value }] };
      expect(() => parseManifestJson(JSON.stringify(manifest))).toThrow(/HH:MM/);
    }
  });

  test("the form prefills from the stored time, not the declared default", () => {
    storage.set("read-aware-plugin.time-test.settings", JSON.stringify({ start: "21:30" }));
    const view = buildPluginSettingsView(parseManifestJson(JSON.stringify(base)));
    expect(view?.fields[0]).toMatchObject({ value: "21:30" });
  });
});

describe("date, multiChoice and maxLength settings fields (views 1.15)", () => {
  const base = {
    id: "views-115-test",
    name: "Views 1.15 Test",
    version: "1.0.0",
    schemaVersion: 1,
    requires: {},
    settings: [
      { kind: "date", id: "since", label: "Since", value: "2027-01-01", min: "2026-01-01", max: "2027-12-31" },
      {
        kind: "multiChoice",
        id: "days",
        label: "Days",
        value: ["mon"],
        options: [
          { value: "mon", label: "Mon" },
          { value: "tue", label: "Tue" },
        ],
        minSelected: 1,
      },
      { kind: "text", id: "title", label: "Title", value: "Daily", maxLength: 8 },
    ],
  };
  const withField = (index: number, patch: Record<string, unknown>) => ({
    ...base,
    settings: base.settings.map((field, at) => (at === index ? { ...field, ...patch } : field)),
  });

  beforeAll(() => initI18n("en"));

  test("valid declarations survive manifest validation", () => {
    const parsed = parseManifestJson(JSON.stringify(base));
    expect(parsed.settings).toMatchObject(base.settings);
  });

  test("malformed declarations are rejected at install", () => {
    const invalid: Array<[number, Record<string, unknown>, RegExp]> = [
      [0, { value: "2027-02-30" }, /YYYY-MM-DD/],
      [0, { min: "01/01/2026" }, /YYYY-MM-DD/],
      [0, { min: "2028-01-01" }, /min no later than max/],
      [
        1,
        {
          options: [
            { value: "mon", label: "Mon" },
            { value: "mon", label: "Again" },
          ],
        },
        /unique values/,
      ],
      [1, { options: undefined }, /unique values/],
      [1, { value: ["wed"] }, /name declared options/],
      [1, { value: "mon" }, /name declared options/],
      [1, { minSelected: 3 }, /minSelected/],
      [2, { maxLength: 0 }, /maxLength/],
      [2, { maxLength: 2.5 }, /maxLength/],
    ];
    for (const [index, patch, message] of invalid) {
      expect(() => parseManifestJson(JSON.stringify(withField(index, patch))), JSON.stringify(patch)).toThrow(message);
    }
  });

  test("the form prefills from stored values, dropping what no longer fits the field", () => {
    const manifest = parseManifestJson(JSON.stringify(base));
    storage.set(
      "read-aware-plugin.views-115-test.settings",
      JSON.stringify({ since: "2027-06-15", days: ["tue", "gone", "mon"], title: "Weekly" }),
    );
    expect(buildPluginSettingsView(manifest)?.fields.map((field) => "value" in field && field.value)).toEqual([
      "2027-06-15",
      ["mon", "tue"],
      "Weekly",
    ]);
    storage.set(
      "read-aware-plugin.views-115-test.settings",
      JSON.stringify({ since: "June 15", days: "mon", title: 7 }),
    );
    expect(buildPluginSettingsView(manifest)?.fields.map((field) => "value" in field && field.value)).toEqual([
      "2027-01-01",
      ["mon"],
      "Daily",
    ]);
  });

  test("the settings page refuses values outside the declaration without writing", async () => {
    const view = buildPluginSettingsView(parseManifestJson(JSON.stringify(base)))!;
    expect(await view.onSubmit({ since: "2025-12-31", days: [], title: "Too long!" })).toEqual({
      fieldErrors: {
        since: "Choose a date from Jan 1, 2026 to Dec 31, 2027.",
        days: "Choose at least 1 option.",
        title: "Use at most 8 characters.",
      },
    });
    expect(readPluginSettingsValues(base.id)).toEqual({});
    expect(await view.onSubmit({ since: "", days: ["mon", "tue"], title: "Weekly" })).toBeUndefined();
    expect(readPluginSettingsValues(base.id)).toEqual({ since: "", days: ["mon", "tue"], title: "Weekly" });
  });
});

describe("settings access manifest", () => {
  test("accepts exact paths and explicit section groups", () => {
    const parsed = parseManifestJson(
      JSON.stringify({
        id: "theme-schedule",
        name: "Theme Schedule",
        version: "1.0.0",
        schemaVersion: 1,
        requires: {},
        settingsAccess: {
          read: ["appearance.theme", "shortcuts.plugin.example%3Aopen%2E%2A"],
          write: ["appearance.*"],
        },
      }),
    );

    expect(parsed.settingsAccess).toEqual({
      read: ["appearance.theme", "shortcuts.plugin.example%3Aopen%2E%2A"],
      write: ["appearance.*"],
    });
  });

  test("rejects blanket, malformed, and unknown access declarations", () => {
    for (const settingsAccess of [
      { write: ["*"] },
      { read: ["appearance..theme"] },
      { mutate: ["appearance.theme"] },
    ]) {
      expect(() =>
        parseManifestJson(
          JSON.stringify({
            id: "bad-access",
            name: "Bad Access",
            version: "1.0.0",
            schemaVersion: 1,
            requires: {},
            settingsAccess,
          }),
        ),
      ).toThrow(/settingsAccess/);
    }
  });

  test("the retired appearance permission is no longer accepted", () => {
    expect(() =>
      parseManifestJson(
        JSON.stringify({
          id: "old-theme-switcher",
          name: "Old Theme Switcher",
          version: "1.0.0",
          schemaVersion: 1,
          requires: {},
          permissions: ["ui:appearance"],
        }),
      ),
    ).toThrow(/unknown permission/);
  });
});

describe("capability requirements manifest", () => {
  const base = {
    id: "requirements-test",
    name: "Requirements Test",
    version: "1.0.0",
    schemaVersion: 1,
  };

  test("requires an explicit capability contract", () => {
    expect(() => parseManifestJson(JSON.stringify(base))).toThrow(/manifest\.requires/);
  });

  test("accepts known capabilities with semver ranges", () => {
    const parsed = parseManifestJson(
      JSON.stringify({
        ...base,
        requires: {
          domains: { settings: "^1.0.0" },
          services: { storage: ">=1.0.0 <2" },
        },
      }),
    );
    expect(parsed.requires.services?.storage).toBe(">=1.0.0 <2");
  });

  test("rejects unknown capability ids and invalid ranges", () => {
    expect(() => parseManifestJson(JSON.stringify({ ...base, requires: { domains: { shelf: "^1.0.0" } } }))).toThrow(
      /unknown capability/,
    );
    expect(() =>
      parseManifestJson(JSON.stringify({ ...base, requires: { services: { storage: "tomorrow" } } })),
    ).toThrow(/semver range/);
  });
});

describe("plugin data schema manifest", () => {
  test("requires a positive integer schema version", () => {
    for (const schemaVersion of [undefined, 0, -1, 1.5, "1"]) {
      expect(() =>
        parseManifestJson(
          JSON.stringify({
            id: "schema-test",
            name: "Schema Test",
            version: "1.0.0",
            schemaVersion,
            requires: {},
          }),
        ),
      ).toThrow(/schemaVersion/);
    }
  });
});

test("coalesced settings invalidation retains reaction ancestry for Worker and provider refresh", async () => {
  await Promise.resolve();
  const events: object[] = [];
  const off = onAppEvent("plugin-storage-changed", (event) => {
    if (event.pluginId === manifest.id) events.push(event);
  });
  const rule = "rule:settings-test:refresh";
  const first = reactionActor("plugin:settings-test", rule, actorCause(causalActor("user"))!);
  const second = reactionActor("plugin:settings-test", rule, actorCause(causalActor("user"))!);
  try {
    await Promise.all([
      writePluginSettingsValues(manifest.id, { enabled: true }, first),
      writePluginSettingsValues(manifest.id, { enabled: false }, second),
    ]);
    await Promise.resolve();
    expect(events).toHaveLength(1);
    expect(() => assertReactionAllowed(eventCause(events[0]!), rule)).toThrow(
      expect.objectContaining({ code: "plugin/event-cycle" }),
    );
    expect(readPluginSettingsValues(manifest.id)).toEqual({ enabled: false });
  } finally {
    off();
  }
});
