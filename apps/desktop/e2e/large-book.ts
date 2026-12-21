/**
 * A book whose file is too large for one sync request: Refactoring under its
 * own title, with plates of incompressible bytes stored beside its chapters,
 * so the relay receives and serves it as several 8 MiB parts
 * (`BLOB_CHUNK_BYTES`). The plates are not in the manifest; the reader never
 * loads them, and the book opens like the original.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import { seededRandom } from "./fault-proxy";
import { BOOKS } from "./ui";

/** The large books a suite can make: the same text, other titles and plates, so other files. */
export const LARGE_BOOKS = {
  illustrated: { title: "Refactoring, Illustrated Edition", seed: 20_261_222 },
  annotated: { title: "Refactoring, Annotated Edition", seed: 20_261_223 },
} as const;

/** The file's size: three parts of the relay's chunked uploads. */
export const LARGE_BOOK_BYTES = 20 * 1024 * 1024;

/** Writes a large book into `dir` and returns its path. */
export function writeLargeBook(dir: string, book: keyof typeof LARGE_BOOKS): string {
  const { title, seed } = LARGE_BOOKS[book];
  const entries = unzipSync(readFileSync(BOOKS.refactoring.file));
  const files: Zippable = {};
  for (const [name, bytes] of Object.entries(entries)) {
    if (name.endsWith("/")) continue;
    const content = name.endsWith(".opf")
      ? strToU8(strFromU8(bytes).replace(/<dc:title>[^<]*<\/dc:title>/, `<dc:title>${title}</dc:title>`))
      : bytes;
    // The mimetype comes first and uncompressed, as EPUB requires.
    files[name] = name === "mimetype" ? [content, { level: 0 }] : content;
  }
  const original = Object.values(entries).reduce((total, bytes) => total + bytes.byteLength, 0);
  const plates = new Uint8Array(Math.max(0, LARGE_BOOK_BYTES - original));
  const random = seededRandom(seed);
  for (let at = 0; at < plates.length; at += 4) {
    const word = Math.floor(random() * 4_294_967_296);
    plates[at] = word & 0xff;
    plates[at + 1] = (word >>> 8) & 0xff;
    plates[at + 2] = (word >>> 16) & 0xff;
    plates[at + 3] = word >>> 24;
  }
  files["OEBPS/Images/plates.bin"] = [plates, { level: 0 }];
  const ordered: Zippable = { mimetype: files.mimetype! };
  for (const [name, value] of Object.entries(files)) if (name !== "mimetype") ordered[name] = value;
  const path = join(dir, `refactoring-${book}.epub`);
  writeFileSync(path, zipSync(ordered));
  return path;
}
