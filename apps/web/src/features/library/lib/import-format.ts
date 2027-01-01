import type { TFunction } from "i18next";
import { AppError, BOOK_IMPORT_FORMATS } from "@read-aware/core";
import { invoke } from "@/platform/ipc";
import { isTauri } from "@/platform/environment";
import { createLogger } from "@/platform/logger";
import { settleFormat, sniffBookFormat } from "./book-format-sniff";
import type { BookFile } from "@foliate/book";
import type { BookFormat, BookImportSource } from "./library-types";

const log = createLogger("library");

/** Name / size / MIME of a source without touching its bytes. */
export function sourceFileInfo(source: BookImportSource): {
  name: string;
  size: number;
  type: string;
} {
  if (source.kind === "native-resource") return { name: source.name, size: source.size, type: source.type };
  return source.kind === "native-path"
    ? { name: source.name, size: source.size, type: "" }
    : { name: source.file.name, size: source.file.size, type: source.file.type };
}

/** Format from the file name / MIME type alone; null when neither says. */
export function formatFromName(name: string, type = ""): BookFormat | null {
  const lower = name.toLowerCase();
  return (
    BOOK_IMPORT_FORMATS.find(
      (entry) =>
        entry.extensions.some((extension) => lower.endsWith("." + extension)) || entry.mimeTypes.includes(type),
    )?.format ?? null
  );
}

/** A file's format, by its name and by its bytes; null when neither says. */
export async function bookFileFormat(file: BookFile): Promise<BookFormat | null> {
  return settleFormat(formatFromName(file.name ?? "", file.type), await sniffBookFormat(file));
}

/**
 * Head window for import-time format sniffing. Every magic number sits in the
 * first 4 KB, the names of a ZIP's first files within 64 KB, and the MOBI/AZW3
 * discriminator (record 0) almost always there too; a record beyond the window
 * falls back to "mobi".
 */
const SNIFF_HEAD_BYTES = 64 * 1024;

/** The first bytes of a source the shell holds. */
function readHead(source: Exclude<BookImportSource, { kind: "file" }>): Promise<ArrayBuffer> {
  return source.kind === "native-resource"
    ? invoke<ArrayBuffer>("resource_read", { id: source.resourceId, offset: 0, length: SNIFF_HEAD_BYTES })
    : invoke<ArrayBuffer>("read_book_head", { path: source.path, length: SNIFF_HEAD_BYTES });
}

async function sniffSource(
  source: BookImportSource,
  name: string,
  named: BookFormat | null,
): Promise<BookFormat | null> {
  if (source.kind === "file") return sniffBookFormat(source.file);
  if (!isTauri()) return null;
  try {
    // A head-window File is all the sniffer ever reads from.
    return await sniffBookFormat(new File([await readHead(source)], name));
  } catch (error) {
    // The name still says what it is, and the import reports what it cannot read itself.
    // Without that, a resource that is gone is not a format nobody knows.
    if (!named && source.kind === "native-resource") throw error;
    log.warn(`Unable to sniff the format of ${name}`, error);
    return null;
  }
}

/**
 * Decide a source's format, by its name or MIME type and by its bytes (some
 * Android providers return extension-less display names; renamed files exist
 * everywhere). Throws the localized "unsupported" error when neither
 * recognizes it.
 */
export async function detectBookFormat(source: BookImportSource, t: TFunction<"shelf">): Promise<BookFormat> {
  const info = sourceFileInfo(source);
  const named = formatFromName(info.name, info.type);
  const format = settleFormat(named, await sniffSource(source, info.name, named));
  if (format) return format;
  throw new AppError("book/unsupported-format", t("errors.unsupportedFormat", { name: info.name }));
}
