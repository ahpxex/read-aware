/**
 * Read access to a ZIP package held in memory (DOCX, ODT): its entry names and
 * one entry at a time. Entries are inflated only when asked for, so embedded
 * media stay compressed until a section that shows them is built. A part is
 * found however the package writes its name, as the entries of an EPUB are.
 */
import { AppError } from "@read-aware/core";
import { entryFinder } from "@foliate/entry-names";
import { decodeEntryText } from "@foliate/entry-text";
import { isParseFailure } from "@foliate/errors";
import { parseXML } from "@foliate/xml-document";
import { rebuildZipDirectory } from "@foliate/zip-directory";
import { unzipSync, type UnzipFileFilter } from "fflate";
import { createLogger } from "@/platform/logger";

const log = createLogger("reader");

export type ZipPackage = {
  readonly names: readonly string[];
  has(name: string): boolean;
  read(name: string): Uint8Array | null;
  /** A part as XML, or null when it is missing or nothing can be made of it. */
  xml(name: string): Document | null;
};

const unzip = (bytes: Uint8Array, filter: UnzipFileFilter) => {
  try {
    return unzipSync(bytes, { filter });
  } catch (cause) {
    throw new AppError("book/parse-failed", "The document's package could not be unpacked", { cause });
  }
};

const namesIn = (bytes: Uint8Array): string[] => {
  const names: string[] = [];
  unzip(bytes, (file) => {
    names.push(file.name);
    return false;
  });
  return names;
};

/** The package with its directory made again after it, for one that lost its own. */
function mended(bytes: Uint8Array): Uint8Array | null {
  const directory = rebuildZipDirectory(bytes);
  if (!directory) return null;
  const whole = new Uint8Array(bytes.length + directory.length);
  whole.set(bytes);
  whole.set(directory, bytes.length);
  return whole;
}

function openedPackage(given: Uint8Array): { bytes: Uint8Array; names: string[] } {
  try {
    return { bytes: given, names: namesIn(given) };
  } catch (error) {
    const bytes = mended(given);
    if (!bytes) throw error;
    return { bytes, names: namesIn(bytes) };
  }
}

export function openZipPackage(given: Uint8Array): ZipPackage {
  const { bytes, names } = openedPackage(given);
  const find = entryFinder(names);
  const read = (name: string) => {
    const entry = find(name);
    return entry === undefined ? null : (unzip(bytes, (file) => file.name === entry)[entry] ?? null);
  };
  return {
    names,
    has: (name) => find(name) !== undefined,
    read,
    xml: (name) => {
      try {
        const entry = read(name);
        return entry?.length ? parseXML(decodeEntryText(entry), name) : null;
      } catch (error) {
        if (!isParseFailure(error)) throw error;
        // The document reads without its styles or its notes; its text is asked for by the converter.
        log.warn(`Part ${name} of the document could not be read`, error);
        return null;
      }
    },
  };
}

/** Resolve a package-relative target (`../media/a.png`) against the part that names it. */
export function resolvePackagePath(fromPart: string, target: string): string {
  if (target.startsWith("/")) return normalizePath(target.slice(1));
  const base = fromPart.includes("/") ? fromPart.slice(0, fromPart.lastIndexOf("/") + 1) : "";
  return normalizePath(base + target);
}

function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of decodePath(path).split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

const decodePath = (path: string) => {
  try {
    return decodeURI(path);
  } catch {
    // A literal `%` in a part name is not an escape.
    return path;
  }
};

/** Media types the reader iframe can display, by file extension. Others (EMF, WMF, TIFF) are skipped. */
export function displayableImageType(path: string): string | null {
  const extension = path.toLowerCase().split(".").pop() ?? "";
  switch (extension) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "bmp":
      return "image/bmp";
    case "webp":
      return "image/webp";
    case "svg":
      return "image/svg+xml";
    case "avif":
      return "image/avif";
    default:
      return null;
  }
}
