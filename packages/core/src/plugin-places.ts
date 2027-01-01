/**
 * The places of the app a plugin's block can stand at: a named part of the
 * interface, and the side of it. A name is part of the plugin contract and
 * never changes what it means; on a phone, what stands beside a part opens
 * from a button above it.
 */
export const PLUGIN_BLOCK_PLACES = [
  /** A page of its own, which the reader opens from the header or puts into the navigation. */
  "page",
  /** In place of the whole library page. */
  "shelf:instead",
  /** In place of the covers: one more layout the reader can choose. */
  "shelf.wall:instead",
  "shelf.wall:above",
  /** Beside the books, where a line begins (left, in most languages). */
  "shelf.wall:start",
  /** Beside the books, where a line ends. */
  "shelf.wall:end",
  /** A book's own page. */
  "book:below",
  /** The page after a book's last one. */
  "book-end:below",
  /** The Agent's page before a conversation begins. */
  "agent:below",
  /** The reading statistics. */
  "stats:above",
] as const;

export type PluginBlockPlace = (typeof PLUGIN_BLOCK_PLACES)[number];

/** The parts the library page is made of, in their order, as a plugin's view can hold them too. */
export const SHELF_PARTS = ["shelf.head", "shelf.wall"] as const;

/** A part of one of the app's pages, by its name. */
export type AppBlockName = (typeof SHELF_PARTS)[number];
export const APP_BLOCKS: readonly AppBlockName[] = SHELF_PARTS;

/** The shelf's own groupings that books are filtered by; a plugin's are named `<plugin>:<grouping>`. */
export const SHELF_FILTERS = ["collection", "author", "status", "format"] as const;
