/**
 * The books the reader view suite reads, made in the page: a small EPUB with
 * what a novel has (chapters, a note, an illustration, a link) and a comic,
 * both as files, so the engine opens and parses them as it does an imported
 * book.
 */
import { zipSync, strToU8, type Zippable } from "fflate";

const xhtml = (title: string, body: string, direction: "ltr" | "rtl" = "ltr") => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" dir="${direction}">
<head><title>${title}</title></head><body>${body}</body></html>`;

/** Paragraphs to fill several pages, each naming itself so a test can tell where it is. */
const paragraphs = (chapter: string, count: number) =>
  Array.from(
    { length: count },
    (_, index) =>
      `<p id="${chapter}-p${index + 1}">${chapter} paragraph ${index + 1} begins here. The river ran on past the mill. Nobody on the bank spoke for a while.</p>`,
  ).join("\n");

/** The note card test marks this sentence; it stands alone in its paragraph. */
export const MARKED_SENTENCE = "Call me Ishmael.";

export const NOVEL_CHAPTERS = {
  one: { href: "OPS/one.xhtml", title: "Loomings" },
  two: { href: "OPS/two.xhtml", title: "The Carpet-Bag" },
  three: { href: "OPS/three.xhtml", title: "Epilogue" },
} as const;

/** `direction` is the way its text runs and its pages turn. */
function novelFiles(direction: "ltr" | "rtl"): Zippable {
  const chapters = {
    "OPS/one.xhtml": xhtml(
      "Loomings",
      `<h1>Loomings</h1>
<p id="opening">${MARKED_SENTENCE}</p>
<p id="links">See <a id="chapter-link" href="two.xhtml">the second chapter</a>, or the note<a id="noteref" epub:type="noteref" href="notes.xhtml#n1">1</a>,
or the aside<img id="inline-note" class="epub-footnote" zy-footnote="An aside kept in the marker itself." alt="note" src="mark.svg"/>.</p>
<p><img id="plate" src="plate.svg" alt="A whaling ship"/></p>
<p id="button-line"><button id="book-button" type="button">A button of the book</button></p>
${paragraphs("one", 60)}`,
      direction,
    ),
    "OPS/two.xhtml": xhtml("The Carpet-Bag", `<h1>The Carpet-Bag</h1>${paragraphs("two", 40)}`, direction),
    "OPS/three.xhtml": xhtml(
      "Epilogue",
      `<h1>Epilogue</h1><p id="last">And I only am escaped alone to tell thee.</p>`,
      direction,
    ),
    "OPS/notes.xhtml": xhtml(
      "Notes",
      `<aside id="n1" epub:type="footnote"><p>1. A note on the name, held at the back.</p></aside>`,
    ),
  };
  const files: Record<string, string> = {
    mimetype: "application/epub+zip",
    "META-INF/container.xml": `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    "OPS/package.opf": `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" unique-identifier="uid" version="3.0">
<metadata><dc:identifier id="uid">reader-view-novel</dc:identifier><dc:title>Moby-Dick</dc:title><dc:language>en</dc:language><dc:creator>Herman Melville</dc:creator></metadata>
<manifest>
<item id="one" href="one.xhtml" media-type="application/xhtml+xml"/>
<item id="two" href="two.xhtml" media-type="application/xhtml+xml"/>
<item id="three" href="three.xhtml" media-type="application/xhtml+xml"/>
<item id="notes" href="notes.xhtml" media-type="application/xhtml+xml"/>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="plate" href="plate.svg" media-type="image/svg+xml"/>
<item id="mark" href="mark.svg" media-type="image/svg+xml"/>
</manifest>
<spine page-progression-direction="${direction}"><itemref idref="one"/><itemref idref="two"/><itemref idref="three"/><itemref idref="notes" linear="no"/></spine></package>`,
    "OPS/nav.xhtml": xhtml(
      "Contents",
      `<nav epub:type="toc"><ol><li><a href="one.xhtml">Loomings</a></li><li><a href="two.xhtml">The Carpet-Bag</a></li><li><a href="three.xhtml">Epilogue</a></li></ol></nav>`,
    ),
    "OPS/plate.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="#446"/></svg>`,
    "OPS/mark.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><circle cx="6" cy="6" r="5" fill="#a33"/></svg>`,
    ...chapters,
  };
  return Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(text)]));
}

export function novelFile(direction: "ltr" | "rtl" = "ltr"): File {
  return new File([zipSync(novelFiles(direction))], "moby-dick.epub", { type: "application/epub+zip" });
}

/** A comic of `count` pages, each a flat color with its number, 600 by 900. */
export async function comicFile(count = 4): Promise<File> {
  const pages: Zippable = {};
  for (let index = 0; index < count; index++) {
    const canvas = document.createElement("canvas");
    canvas.width = 600;
    canvas.height = 900;
    const context = canvas.getContext("2d")!;
    context.fillStyle = `hsl(${index * 80} 60% 70%)`;
    context.fillRect(0, 0, 600, 900);
    const png = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No PNG"))), "image/png"),
    );
    pages[`page-${index + 1}.png`] = new Uint8Array(await png.arrayBuffer());
  }
  return new File([zipSync(pages)], "comic.cbz", { type: "application/vnd.comicbook+zip" });
}
