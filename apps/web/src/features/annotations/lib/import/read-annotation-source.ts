/**
 * Reads a picked file as whichever source it is. The file's content decides,
 * not its name: a Kobo database is SQLite, a KOReader sidecar a Lua table,
 * a Kindle clippings file entries closed by lines of "=".
 */
import { AppError } from "@read-aware/core";
import { looksLikeKindleClippings, parseKindleClippings } from "./kindle-clippings";
import { looksLikeKoreaderSidecar, parseKoreaderSidecar } from "./koreader-sidecar";
import { looksLikeSqlite, readKoboDatabase } from "./kobo-database";
import type { ImportedSource } from "./imported-annotations";

/** A clippings file of years of reading is a few MiB; a sidecar far less. */
export const MAX_TEXT_SOURCE_BYTES = 64 * 1024 * 1024;

export type SourceFile = {
  id: string;
  size: number;
  read(offset: number, length: number): Promise<ArrayBuffer>;
};

const CHUNK = 1024 * 1024;

async function readAll(file: SourceFile): Promise<Uint8Array> {
  if (file.size > MAX_TEXT_SOURCE_BYTES)
    throw new AppError("annotations/import-too-large", "The file is larger than an annotation export can be");
  const bytes = new Uint8Array(file.size);
  for (let offset = 0; offset < file.size; ) {
    const chunk = new Uint8Array(await file.read(offset, Math.min(CHUNK, file.size - offset)));
    if (!chunk.length) break;
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

export async function readAnnotationSource(file: SourceFile): Promise<ImportedSource> {
  const head = new Uint8Array(await file.read(0, Math.min(16, file.size)));
  if (looksLikeSqlite(head)) return readKoboDatabase(file.id);
  const bytes = await readAll(file);
  const text = new TextDecoder("utf-8").decode(bytes);
  if (looksLikeKoreaderSidecar(text)) return parseKoreaderSidecar(bytes);
  if (looksLikeKindleClippings(text)) return parseKindleClippings(text);
  throw new AppError(
    "annotations/import-unrecognized",
    "Not a Kindle clippings file, a KOReader book settings file or a Kobo database",
  );
}
