/**
 * The host's limits on what a book carries (packages/core/src/book-metadata.ts),
 * restated because a plugin bundle cannot import the app's core package. A
 * value past them would be refused by the host and fail that part of a book.
 */
export const TAG_MAX_CHARS = 64;
export const TAGS_PER_BOOK = 64;
