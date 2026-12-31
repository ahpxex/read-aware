/**
 * Where the reader has plugins' sections stand (Settings → Customize). A layout
 * preference: device-local, and kept while its plugin is off or gone.
 *
 * Until the reader chooses, a section of a plugin they installed stands in the
 * first of its places, and a built-in plugin's stands nowhere: nobody asked for it.
 */
import { atom } from "jotai";
import type { PluginSectionPlace } from "@read-aware/plugin-types";
import { localKV, onLocalKVChange } from "@/platform/local-store";
import { SECTION_PLACES } from "../lib/surface-contributions";
import type { ContributionKey, RegisteredSection } from "../lib/plugin-types";
import { actionEnabled, actionVisible } from "../lib/plugin-action-state";
import { sectionsAtom } from "./contributions";
import { installedPluginsAtom } from "./installed-plugins";

const STORAGE_KEY = "read-aware-plugin-sections";

type ChosenPlaces = Readonly<Record<ContributionKey, readonly PluginSectionPlace[]>>;

function readChosen(raw?: string | null): ChosenPlaces {
  try {
    if (raw === undefined) raw = localKV.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([key, places]) =>
        Array.isArray(places) ? [[key, SECTION_PLACES.filter((place) => places.includes(place))]] : [],
      ),
    );
  } catch {
    // A malformed value chooses nothing, as before the first choice.
    return {};
  }
}

const chosenAtom = atom<ChosenPlaces>(readChosen());
chosenAtom.onMount = (set) => {
  set(readChosen());
  return onLocalKVChange((key, value) => {
    if (key === STORAGE_KEY) set(readChosen(value));
  });
};

export type PlacedSection = {
  section: RegisteredSection;
  /** Where it stands now; never a place it does not offer. */
  places: readonly PluginSectionPlace[];
};

/** Every section plugins offer now, and where each stands. */
export const placedSectionsAtom = atom<readonly PlacedSection[]>((get) => {
  const chosen = get(chosenAtom);
  const builtin = new Set(
    get(installedPluginsAtom)
      .filter((plugin) => plugin.builtin)
      .map(({ manifest }) => manifest.id),
  );
  return get(sectionsAtom)
    .filter((section) => actionVisible(section) && actionEnabled(section))
    .map((section) => {
      const places = chosen[section.key] ?? (builtin.has(section.pluginId) ? [] : section.places.slice(0, 1));
      return { section, places: section.places.filter((place) => places.includes(place)) };
    });
});

/** Have a section stand in a place, or no longer. Its other places stay as they are. */
export const setSectionPlaceAtom = atom(
  null,
  (get, set, { section, place, shown }: { section: RegisteredSection; place: PluginSectionPlace; shown: boolean }) => {
    const now = get(placedSectionsAtom).find((placed) => placed.section.key === section.key)?.places ?? [];
    const next: ChosenPlaces = {
      ...get(chosenAtom),
      [section.key]: SECTION_PLACES.filter((other) => (other === place ? shown : now.includes(other))),
    };
    set(chosenAtom, next);
    localKV.setItem(STORAGE_KEY, JSON.stringify(next));
  },
);
