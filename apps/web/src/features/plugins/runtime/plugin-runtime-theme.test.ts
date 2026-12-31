import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { getDefaultStore } from "jotai";
import type { PluginManifest, PluginRuntimeTheme } from "@read-aware/plugin-types";
import { ResourceOwner } from "@/services/resource-owner";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { pluginThemesAtom, pluginSettingsPagesAtom, registerThemeContribution } from "../state/contributions";
import { buildPluginContext } from "./plugin-context";
import { resolveReaderPalette } from "@/features/settings/lib/reader-theme";
import { describeContext } from "./plugin-worker-host";
import { readerThemeBases } from "./plugin-runtime-theme";
import { isPluginRef } from "../lib/plugin-theme";
import { i18n, initI18n } from "@/i18n";

const manifest: PluginManifest = {
  id: "background-test",
  name: "Background",
  version: "1.0.0",
  schemaVersion: 1,
  permissions: ["ui:themes"],
  requires: {},
};
const input: PluginRuntimeTheme = {
  id: "picture",
  name: "Picture",
  polarity: "light",
  reader: { palette: { bg: "#fff", text: "#222", selection: "#eee", rule: "#aaa", faint: "#ddd", muted: "#666" } },
  readerBackground: { assetKey: "picture", assetRevision: "a".repeat(32), opacity: 0.25, dim: 0.1 },
};
const cleanups: (() => void)[] = [];
let native: NativeShell;
beforeEach(() => {
  // A promoted plugin recovers its durable jobs; these have none.
  native = installNativeShell().answer("durable_job_list", []);
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  native.restore();
});
function fixture(permissions = manifest.permissions) {
  const runtime = buildPluginContext({ ...manifest, permissions }, "0.6.7", []);
  cleanups.push(() => runtime.lifecycle.stop());
  return runtime;
}
function images() {
  native.answer("resource_open_plugin_asset", { id: "native", size: 4, name: "picture.png", mimeType: "image/png" });
  const open = spyOn(ResourceOwner.prototype, "importAsset").mockImplementation(async (read) => {
    await read();
    return {
      id: "owned",
      name: "picture.png",
      mimeType: "image/png",
      size: 4,
      source: "asset",
      state: "ready",
      expiresAt: Date.now() + 1000,
    };
  });
  const preview = spyOn(ResourceOwner.prototype, "imagePreview").mockResolvedValue(
    new Blob(["png"], { type: "image/png" }),
  );
  const release = spyOn(ResourceOwner.prototype, "release").mockResolvedValue(undefined);
  const create = spyOn(URL, "createObjectURL").mockImplementation(() => `blob:background-${Math.random()}`);
  const revoke = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  cleanups.push(() => {
    for (const mock of [open, preview, release, create, revoke]) mock.mockRestore();
  });
  return { preview, release, create, revoke };
}

test("runtime image themes are permission-gated and discoverable through the Worker context", () => {
  expect(fixture([]).context.contributions.themes).toBeUndefined();
  expect(JSON.stringify(describeContext(fixture().context))).toContain("themes");
});

test("owned assets decode before staged publication; replacement and disposal release exact URLs", async () => {
  const mocks = images();
  const runtime = fixture();
  const first = await runtime.context.contributions.themes!.register(input);
  expect(native.callsTo("resource_open_plugin_asset")).toEqual([
    { pluginId: manifest.id, key: "picture", expectedRevision: "a".repeat(32) },
  ]);
  expect(mocks.release).toHaveBeenCalledWith("owned");
  expect(mocks.create).not.toHaveBeenCalled();
  runtime.lifecycle.promote();
  const palette = () => resolveReaderPalette("plugin:background-test:picture", getDefaultStore().get(pluginThemesAtom));
  const oldUrl = palette().background!.url;
  const second = await runtime.context.contributions.themes!.register({
    ...input,
    readerBackground: { ...input.readerBackground!, opacity: 0.8 },
  });
  first.dispose();
  expect(mocks.revoke).toHaveBeenCalledWith(oldUrl);
  expect(palette().background?.opacity).toBe(0.8);
  second.dispose();
  expect(palette().background).toBeUndefined();
  expect(mocks.revoke).toHaveBeenCalledTimes(2);
});

test("invalid parameters and corrupt replacement images preserve the live theme", async () => {
  const mocks = images();
  const runtime = fixture();
  runtime.lifecycle.promote();
  await runtime.context.contributions.themes!.register(input);
  const current = getDefaultStore()
    .get(pluginThemesAtom)
    .find((item) => item.pluginId === manifest.id);
  for (const change of [{ opacity: NaN }, { dim: 2 }, { assetKey: "../other" }, { assetRevision: "stale" }]) {
    await expect(
      runtime.context.contributions.themes!.register({
        ...input,
        readerBackground: { ...input.readerBackground!, ...change },
      }),
    ).rejects.toMatchObject({ code: "plugin/invalid-argument" });
  }
  mocks.preview.mockRejectedValueOnce(new Error("corrupt image"));
  await expect(runtime.context.contributions.themes!.register(input)).rejects.toThrow("corrupt image");
  expect(
    getDefaultStore()
      .get(pluginThemesAtom)
      .find((item) => item.pluginId === manifest.id),
  ).toBe(current);
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.release).toHaveBeenCalledTimes(2);
});

test("retirement during decoding prevents late publication", async () => {
  const mocks = images();
  const runtime = fixture();
  runtime.lifecycle.promote();
  const deferred = Promise.withResolvers<Blob>();
  mocks.preview.mockReturnValueOnce(deferred.promise);
  const pending = runtime.context.contributions.themes!.register(input);
  const outcome = pending.then(
    () => null,
    (error: unknown) => error,
  );
  for (let i = 0; i < 20 && !mocks.preview.mock.calls.length; i++) await Promise.resolve();
  runtime.lifecycle.stop();
  deferred.resolve(new Blob(["png"], { type: "image/png" }));
  expect(await outcome).toMatchObject({ code: "plugin/cancelled" });
  await runtime.lifecycle.drainCleanups();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.release).toHaveBeenCalledWith("owned");
});

test("reader bases copy palettes and qualified font references without disclosing image assets", async () => {
  const runtime = fixture();
  const registration = registerThemeContribution({
    ...input,
    id: "base",
    key: "base-plugin:base",
    pluginId: "base-plugin",
    pluginName: "Base",
    readerBackground: undefined,
    reader: { palette: input.reader!.palette, typography: { fontFamily: "plugin:base-plugin:serif" } },
  });
  cleanups.push(() => registration.dispose());
  images();
  runtime.lifecycle.promote();
  await runtime.context.contributions.themes!.register(input);
  const bases = await runtime.context.contributions.themes!.readerBases();
  expect(bases.slice(0, 4).map((base) => base.ref)).toEqual(["light", "warm", "sepia", "dark"]);
  expect(bases.some((base) => base.ref === "plugin:background-test:picture")).toBe(false);
  const base = bases.find((entry) => entry.ref === "plugin:base-plugin:base")!;
  expect(JSON.stringify(base)).not.toContain("assetKey");
  await runtime.context.contributions.themes!.register({ ...input, reader: base.reader });
  const theme = getDefaultStore()
    .get(pluginThemesAtom)
    .find((entry) => entry.pluginId === manifest.id)!;
  expect(theme.reader?.typography?.fontFamily).toBe("plugin:base-plugin:serif");
  base.reader.palette.bg = "#123";
  expect(
    (await runtime.context.contributions.themes!.readerBases()).find((entry) => entry.ref === base.ref)?.reader.palette
      .bg,
  ).toBe("#fff");
});

test("custom settings pages are staged, replaceable and retired with their callbacks", async () => {
  const runtime = fixture([]);
  expect(JSON.stringify(describeContext(runtime.context))).toContain("settingsPage");
  const page = () =>
    getDefaultStore()
      .get(pluginSettingsPagesAtom)
      .find((entry) => entry.pluginId === manifest.id);
  const first = runtime.context.contributions.settingsPage!.register({
    view: () => ({ kind: "detail", title: "First", content: [] }),
  });
  expect(page()).toBeUndefined();
  runtime.lifecycle.promote();
  const old = page()!;
  expect((await old.view()).title).toBe("First");
  runtime.context.contributions.settingsPage!.register({
    view: () => ({ kind: "detail", title: "Second", content: [] }),
  });
  first.dispose();
  expect((await page()!.view()).title).toBe("Second");
  expect(() => old.view()).toThrow();
  const current = page()!;
  runtime.lifecycle.stop();
  expect(page()).toBeUndefined();
  expect(() => current.view()).toThrow();
});

test("built-in reader bases are named with the app's page-color copy in the current language", async () => {
  await initI18n("en");
  const original = i18n.language;
  try {
    for (const locale of ["ja", "de", "zh-Hant"]) {
      const reader = await Bun.file(new URL(`../../../i18n/locales/${locale}/reader.json`, import.meta.url)).json();
      await i18n.changeLanguage(locale);
      const bases = readerThemeBases().filter((base) => !isPluginRef(base.ref));
      expect(bases.map((base) => base.ref)).toEqual(["light", "warm", "sepia", "dark"]);
      for (const base of bases) {
        const name = base.name as { default: string; translations?: Record<string, string> };
        expect(name.translations?.[locale]).toBe(reader.pageColorOption[base.ref]);
      }
    }
    await i18n.changeLanguage("en");
    expect(readerThemeBases()[1]?.name).toMatchObject({ default: "Cream" });
  } finally {
    await i18n.changeLanguage(original);
  }
});
