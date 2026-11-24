/**
 * Read access to a ZIP package held in memory (DOCX, ODT): its entry names and
 * one entry at a time. Entries are inflated only when asked for, so embedded
 * media stay compressed until a section that shows them is built.
 */
import { unzipSync } from "fflate";

export type ZipPackage = {
  readonly names: readonly string[];
  has(name: string): boolean;
  read(name: string): Uint8Array | null;
  text(name: string): string | null;
};

export function openZipPackage(bytes: Uint8Array): ZipPackage {
  const names: string[] = [];
  unzipSync(bytes, {
    filter: (file) => {
      names.push(file.name);
      return false;
    },
  });
  const known = new Set(names);
  const read = (name: string) => {
    if (!known.has(name)) return null;
    return unzipSync(bytes, { filter: (file) => file.name === name })[name] ?? null;
  };
  return {
    names,
    has: (name) => known.has(name),
    read,
    text: (name) => {
      const entry = read(name);
      return entry ? new TextDecoder("utf-8").decode(entry) : null;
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
