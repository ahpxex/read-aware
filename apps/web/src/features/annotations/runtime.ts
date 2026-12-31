/**
 * The annotations feature's public surface without its interface, for what the
 * components the index exports depend on themselves: plugins read a book's
 * notes as the document the notes page exports.
 */
export { bookNotesDocument, booksWithNotes } from "./lib/book-notes";
