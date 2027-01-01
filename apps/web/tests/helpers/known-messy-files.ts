/**
 * Files that once could not be read to their end, kept as they were found (see
 * messy-format.ts): what a random file that fails shrinks to goes in here.
 */
import type { MessyFileReading } from "./messy-file-arbitrary";

const file = (reading: Partial<MessyFileReading> & Pick<MessyFileReading, "format">): MessyFileReading => ({
  ...{ faults: [], damage: null, mode: "paginated-single", width: 820, height: 560 },
  ...reading,
  text: { chapters: 3, paragraphs: 2, length: 20, script: "latin", ...reading.text },
});

export const KNOWN_MESSY_FILES: Record<string, MessyFileReading> = {
  "known: short chapters, scrolled": file({
    format: "mobi",
    text: { chapters: 5, paragraphs: 3, length: 5, script: "han" },
    mode: "scroll",
  }),
  "known: short chapters, scrolled in a narrow window": file({
    format: "mobi",
    text: { chapters: 3, paragraphs: 2, length: 187, script: "kana" },
    mode: "scroll",
    width: 390,
  }),
  "known: a scrolled comic with a damaged page": file({
    format: "cbz",
    text: { chapters: 4, paragraphs: 2, length: 20, script: "latin" },
    faults: ["corruptPage"],
    mode: "scroll",
    width: 1280,
  }),
  "known: a scrolled PDF with pages lower than the window": file({
    format: "pdf",
    faults: ["turnedPage"],
    mode: "scroll",
    width: 390,
  }),
};
