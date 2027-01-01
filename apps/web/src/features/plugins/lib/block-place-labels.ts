import type { PluginBlockPlace } from "./plugin-types";

const LABELS = {
  page: "blockPlaces.page",
  "shelf:instead": "blockPlaces.shelfInstead",
  "shelf.wall:instead": "blockPlaces.coversInstead",
  "shelf.wall:above": "blockPlaces.above",
  "shelf.wall:start": "blockPlaces.start",
  "shelf.wall:end": "blockPlaces.end",
  "book:below": "blockPlaces.book",
  "book-end:below": "blockPlaces.bookEnd",
  "agent:below": "blockPlaces.agent",
  "stats:above": "blockPlaces.stats",
} as const satisfies Record<PluginBlockPlace, string>;

/** The words for a place a block can stand at (`plugins` namespace). */
export const blockPlaceLabelKey = (place: PluginBlockPlace) => LABELS[place];
