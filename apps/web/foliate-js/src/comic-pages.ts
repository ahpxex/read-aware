// READAWARE: which files of a comic archive are its pages, and whether a page can be shown.
//
// Comics are folders of scans packed by whatever was at hand: beside the pages
// lie the files of the system they were packed on, and the pages have whatever
// names the scanner gave them. `comic_metadata.rs` (crates/store) chooses a
// cover from the same pages.

import { BookParseError } from "./errors.js";

const PICTURE = /\.(?:jpe?g|jpe|jfif|pjpe?g|pjp|png|gif|bmp|webp|svg|jxl|avif|tiff?|hei[cf])$/i;
/** Folders systems and network drives add beside what was packed: copies and previews, not pages. */
const SYSTEM_FOLDERS = new Set(["__macosx", "@eadir"]);

const isSystemFile = (path: readonly string[]): boolean =>
  path.at(-1)!.startsWith(".") || path.some((folder) => SYSTEM_FOLDERS.has(folder.toLowerCase()));

/** Nothing after a dot but a number, as in `page.001`, says what the file is either. */
const saysNothing = (name: string): boolean => !/\.(?!\d+$)[^.]*$/.test(name);

/** Whether a file of an archive is a picture somebody put there. */
export const isPicture = (name: string): boolean => {
  const path = name.split(/[\\/]/);
  return PICTURE.test(path.at(-1)!) && !isSystemFile(path);
};

/** The pages among an archive's files, in the order they are read. */
export function comicPages(names: readonly string[]): string[] {
  const files = names.flatMap((name) => {
    const path = name.split(/[\\/]/);
    // A folder's own entry ends with a slash.
    return path.at(-1) && !isSystemFile(path) ? [{ name, base: path.at(-1)! }] : [];
  });
  const pictures = files.filter(({ base }) => PICTURE.test(base));
  // Scans saved without an extension are told from nothing else only when nothing else is there.
  return (pictures.length ? pictures : files.filter(({ base }) => saysNothing(base)))
    .map(({ name }) => name)
    .sort(new Intl.Collator([], { numeric: true }).compare);
}

/** An SVG is the one picture a browser does not recognize by its bytes. */
export const asPicture = (blob: Blob, name: string): Blob =>
  !blob.type && /\.svg$/i.test(name) ? blob.slice(0, blob.size, "image/svg+xml") : blob;

/** Holds the picture at `src` ready for the page that shows it; rejects when there is none. */
export const loadPicture = (src: string, name: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const image = new Image();
    // One cut short still shows what there is of it, so it need not decode to its end.
    image.onload = () => resolve(image);
    image.onerror = () => reject(new BookParseError(`Comic page is no picture: ${name}`));
    image.src = src;
  });
