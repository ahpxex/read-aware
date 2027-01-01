/** Every format with a table of its faults; see `messy-format.ts`. */
import { COMIC_RAR, COMIC_TAR, COMIC_ZIP } from "./messy-comics";
import { DOCX, HTML, MARKDOWN, ODT, RTF, TEXT } from "./messy-documents";
import { FB2 } from "./messy-fictionbook";
import type { MessyFormat } from "./messy-format";
import { KF8, MOBI6 } from "./messy-palm";
import { PDF } from "./messy-pdf";

export const MESSY_FORMATS = {
  cbz: COMIC_ZIP,
  cbt: COMIC_TAR,
  cbr: COMIC_RAR,
  pdf: PDF,
  mobi: MOBI6,
  azw3: KF8,
  fb2: FB2,
  docx: DOCX,
  odt: ODT,
  rtf: RTF,
  md: MARKDOWN,
  html: HTML,
  txt: TEXT,
} satisfies Record<string, MessyFormat>;
export type FormatName = keyof typeof MESSY_FORMATS;

export const formatOf = (name: FormatName): MessyFormat => MESSY_FORMATS[name];
export const FORMAT_NAMES = Object.keys(MESSY_FORMATS) as FormatName[];
