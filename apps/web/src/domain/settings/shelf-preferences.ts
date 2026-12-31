import { GROUPS } from "@/features/shelf/lib/shelf-view";
import { contributionText } from "@/i18n/plugin-text";
import type { SettingDefinition, SettingsDraft } from "./catalog";

/** The shelf's own groupings, and those plugins offer. */
const groupings = (state: SettingsDraft) => {
  const offered = [
    ...GROUPS.map((value) => ({ value: value as string, label: value as string })),
    ...state.shelfFacets.map((facet) => ({
      value: facet.key,
      label: contributionText(facet.title),
      source: "plugin" as const,
      pluginName: contributionText(facet.pluginName),
    })),
  ];
  const { group } = state.shelf;
  // Chosen from a plugin that is not running now: what was read can be written back.
  return offered.some(({ value }) => value === group) ? offered : [...offered, { value: group, label: group }];
};

/** View preferences never mutate books, active filters, or the user's selection. */
export function shelfPreferenceDefinitions(): SettingDefinition[] {
  return (
    [
      ["layout", "Shelf layout", ["grid", "list"]],
      ["group", "Shelf grouping", groupings],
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
