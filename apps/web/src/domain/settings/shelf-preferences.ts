import { contributionText } from "@/i18n/plugin-text";
import type { PluginText } from "@read-aware/plugin-types";
import type { SettingDefinition, SettingsDraft } from "./catalog";

type Offered = { key: string; title: PluginText; pluginName: PluginText };

/** The shelf's own, and those plugins offer. */
const choices = (own: readonly string[], plugins: readonly Offered[], chosen: string) => {
  const offered = [
    ...own.map((value) => ({ value, label: value })),
    ...plugins.map(({ key, title, pluginName }) => ({
      value: key,
      label: contributionText(title),
      source: "plugin" as const,
      pluginName: contributionText(pluginName),
    })),
  ];
  // Chosen from a plugin that is not running now: what was read can be written back.
  return offered.some(({ value }) => value === chosen) ? offered : [...offered, { value: chosen, label: chosen }];
};

/** View preferences never mutate books, active filters, or the user's selection. */
export function shelfPreferenceDefinitions(ownGroups: readonly string[]): SettingDefinition[] {
  return (
    [
      [
        "layout",
        "Shelf layout",
        ({ shelf, shelfLayouts }: SettingsDraft) => choices(["grid", "list"], shelfLayouts, shelf.layout),
      ],
      [
        "group",
        "Shelf grouping",
        ({ shelf, shelfFacets }: SettingsDraft) => choices(ownGroups, shelfFacets, shelf.group),
      ],
      ["sort", "Shelf ordering", ["recent", "added", "title", "author", "progress"]],
    ] as const
  ).map(([key, label, values]) => ({
    path: `shelf.${key}`,
    section: "shelf",
    label,
    kind: "enum",
    supportedTargets: ["global"],
    description:
      "Device-local shelf view preference. Does not navigate, select books, filter the library, or alter book data.",
    options: typeof values === "function" ? values : values.map((value) => ({ value, label: value })),
    read: (state) => state.shelf[key],
    write: (state, value) => {
      state.shelf = { ...state.shelf, [key]: value };
    },
  }));
}
