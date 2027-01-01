import { AppError } from "@read-aware/core";
import type { PluginManifest, PluginRuntimeTheme, PluginReaderThemeBase } from "@read-aware/plugin-types";
import { getDefaultStore } from "jotai";
import { pluginThemesAtom } from "../state/contributions";
import { BUILTIN_READER_PALETTES } from "@/features/settings/runtime";
import { invoke } from "@/platform/ipc";
import { i18n } from "@/i18n";
import type { NativeResource, ResourceOwner } from "@/services/resource-owner";
import { validateThemeContributions, toPluginRef, isPluginRef } from "../lib/plugin-theme";
import type { PluginLifecycleController } from "./plugin-lifecycle";

const BUILTIN_BASE_NAMES = { light: "Light", warm: "Cream", sepia: "Sepia", dark: "Dark" } as const;

/** Copy public style values only: image assets/URLs and callbacks never leave
 * their owner. Auto/system are preferences, not concrete bases. Built-in base
 * names come from the app's own page-color copy in the current language;
 * plugins read the bases each time they build a view, so a language switch
 * reaches them on the next read. */
export function readerThemeBases(): PluginReaderThemeBase[] {
  const locale = i18n.language;
  return structuredClone([
    ...(["light", "warm", "sepia", "dark"] as const).map((ref) => ({
      ref,
      name: {
        default: BUILTIN_BASE_NAMES[ref],
        translations: { [locale]: i18n.t(`reader:pageColorOption.${ref}`) },
      },
      polarity: ref === "dark" ? ("dark" as const) : ("light" as const),
      reader: { palette: BUILTIN_READER_PALETTES[ref] },
    })),
    ...getDefaultStore()
      .get(pluginThemesAtom)
      .filter((theme) => theme.reader && !theme.readerBackground)
      .map((theme) => ({
        ref: toPluginRef(theme.pluginId, theme.id),
        name: theme.name,
        polarity: theme.polarity,
        reader: theme.reader!,
      })),
  ]);
}

/** Decode before publishing, so invalid bytes never replace a working theme.
 * Only this plugin's immutable asset revision can supply bytes. Reading during
 * activation is safe: publication and URL allocation wait for promotion. */
export async function prepareRuntimeTheme(
  input: PluginRuntimeTheme,
  manifest: PluginManifest,
  lifecycle: PluginLifecycleController,
  resources: ResourceOwner,
) {
  const theme = validateThemeContributions([input], new Set(manifest.fonts?.map((font) => font.id)), {
    qualifiedFontRefs: true,
  })[0];
  const family = theme.reader?.typography?.fontFamily;
  if (family?.startsWith("plugin:") && !isPluginRef(family) && theme.reader?.typography) {
    theme.reader.typography.fontFamily = toPluginRef(manifest.id, family.slice(7));
  }
  const background = input.readerBackground;
  if (!background) return { theme };
  if (
    !theme.reader ||
    typeof background.assetKey !== "string" ||
    typeof background.assetRevision !== "string" ||
    !/^[a-zA-Z0-9._:-]{1,128}$/.test(background.assetKey) ||
    !/^[a-f0-9]{32}$/.test(background.assetRevision) ||
    ![background.opacity, background.dim].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)
  ) {
    throw new AppError("plugin/invalid-argument", "Invalid reader background");
  }
  const { assetKey, assetRevision, opacity, dim } = background;
  const blob = await lifecycle.read(
    "themes.register",
    async () => {
      const resource = await resources.importAsset(
        () =>
          invoke<NativeResource>("resource_open_plugin_asset", {
            pluginId: manifest.id,
            key: assetKey,
            expectedRevision: assetRevision,
          }),
        lifecycle.signal,
      );
      try {
        return await resources.imagePreview(resource.id, lifecycle.signal);
      } finally {
        await resources.release(resource.id);
      }
    },
    lifecycle.signal,
  );
  return { theme, background: { blob, opacity, dim } };
}
