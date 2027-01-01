/**
 * Files of the other formats as they really come. `messy-book.ts` is about
 * EPUBs; here each format has a table of what is known to be wrong with its
 * files, and makes a book with any of it. What a book must still show is its
 * `words`, and a file that cannot be read at all says so instead of leaving the
 * reader waiting.
 *
 * `messy-formats.ts` (runtime) opens each of them the way the app does and
 * turns it from cover to cover; `messy-formats.e2e.ts` does it in the app.
 */
import type { PlainText } from "./messy-text";

export type MessyFile = {
  name: string;
  type?: string;
  bytes: Uint8Array;
  /** What a reader must come across from the first page to the last. */
  words: string[];
  /** Nothing in the file can be read, and opening it must say so; `maybe` where that depends on who wrote it. */
  hopeless?: true | "maybe";
};

export type MessyFormat = {
  /** What can be wrong with such a file, in words. */
  faults: Readonly<Record<string, string>>;
  make(text: PlainText, faults: readonly string[]): MessyFile | Promise<MessyFile>;
  /** A page of it is a picture: nothing is laid out, and how wide the window is says little. */
  drawn?: boolean;
};

/** A format's table and its maker, which knows the faults by their names. */
export const messyFormat = <Fault extends string>(format: {
  faults: Readonly<Record<Fault, string>>;
  make(text: PlainText, has: (fault: Fault) => boolean): MessyFile | Promise<MessyFile>;
  drawn?: boolean;
}): MessyFormat => ({
  ...format,
  make: (text, faults) => format.make(text, (fault) => faults.includes(fault)),
});

/** The file as a download that broke off: this share of it. */
export const cutShort = (bytes: Uint8Array, share: number): Uint8Array =>
  bytes.slice(0, Math.floor(bytes.length * share));
