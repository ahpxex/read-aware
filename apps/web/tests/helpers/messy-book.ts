/**
 * EPUBs as they really come: put together by converters, by hand and by tools
 * that no longer exist, with files that are missing, cut short or not what the
 * package says they are, and stylesheets written for a page of paper.
 *
 * A `MessyBook` says what is wrong with a book; `messyEpub` makes the file. It
 * is plain data, so a failure prints as something to read and to keep: paste it
 * into `KNOWN_MESSY_BOOKS` and the book is part of every run, in the browser
 * suite (`messy-books`) and in the running app (`messy-books.e2e.ts`).
 * `messy-book-arbitrary.ts` makes them at random.
 */
import { strToU8, zipSync, type Zippable } from "fflate";

/** What can be wrong with a chapter's own file. Every one of these was met in a real book or is a converter's known habit. */
export const FILE_FAULTS = {
  /** The spine names it, the archive does not have it. */
  missing: "its file is not in the archive",
  /** In the archive, and empty. */
  empty: "its file has no bytes",
  /** The file ends in the middle of a paragraph, tags open. */
  truncated: "its file is cut short",
  /** `&nbsp;` and a bare `&`, which no XML parser without a DTD takes. */
  entities: "it uses HTML entities in XHTML",
  /** `<br>` and `<p>` never closed. */
  unclosed: "its tags are not closed",
  /** Entities, and an empty `<title/>`, which an HTML parser reads as the start of a title without end. */
  emptyTitle: "it is no XML, and its title closes itself",
  /** The same with an empty `<script src/>` in its head. */
  emptyScript: "it is no XML, and a script in its head closes itself",
  /** A control character, which XML forbids. */
  controlCharacter: "it has a control character in its text",
  /** White space ahead of the XML declaration. */
  lateDeclaration: "its XML declaration does not come first",
  /** Named with other capitals than in the manifest: fine on the disk it was made on. */
  otherCase: "its name differs from the manifest's in its capitals",
  /** Declared as HTML. */
  asHtml: "the manifest calls it text/html",
  /** Declared as something else altogether. */
  asText: "the manifest gives it a media type of its own",
  /** Nothing in its body. */
  blank: "its body is empty",
  /** Without a body element. */
  noBody: "it has no body",
  /** Stored with a damaged checksum and data. */
  corrupt: "its bytes in the archive are damaged",
  /** UTF-16, as its declaration says. */
  utf16: "it is written in UTF-16",
  /** Listed twice in the reading order. */
  twice: "the reading order lists it twice",
} as const;
export type FileFault = keyof typeof FILE_FAULTS;

/** Faults that leave nothing of a chapter to read: the reader says so, and the book goes on. */
export const UNREADABLE: readonly FileFault[] = ["missing", "corrupt"];

/** What publishers' stylesheets do to a page that is not paper. `{}` of body, paragraphs or the chapter's wrapper (`.chapter`). */
export const STYLES = {
  pageHigh: "html, body { height: 100%; }",
  pageHighCut: "html, body { height: 100%; overflow: hidden; }",
  boxCut: ".chapter { height: 400px; overflow: hidden; }",
  boxScrolls: ".chapter { height: 300px; overflow: auto; }",
  clearsFloats: ".chapter { overflow: hidden; }",
  scrolls: ".chapter { overflow: auto; }",
  screenHigh: ".chapter { min-height: 100vh; }",
  absolute: ".chapter { position: absolute; top: 0; left: 0; }",
  fixed: ".chapter { position: fixed; top: 0; left: 0; width: 100%; }",
  absoluteBody: "body { position: absolute; width: 600px; }",
  floats: ".chapter { float: left; width: 100%; }",
  floatedText: "p { float: left; width: 100%; }",
  inlineBlock: ".chapter { display: inline-block; width: 100%; }",
  flexBody: "body { display: flex; flex-direction: column; }",
  flexRow: "body { display: flex; }",
  grid: ".chapter { display: grid; }",
  tableBody: "body { display: table; }",
  tableBox: ".chapter { display: table; }",
  ownColumns: "body { column-count: 2; }",
  boxColumns: ".chapter { column-count: 2; column-gap: 1em; }",
  unbroken: ".chapter { break-inside: avoid; page-break-inside: avoid; }",
  unbrokenText: "p { page-break-inside: avoid; }",
  breakBefore: "p { page-break-before: always; }",
  breakAfter: ".chapter { page-break-after: always; }",
  breakBoth: ".chapter { page-break-before: always; page-break-after: always; }",
  shifted: ".chapter { position: relative; left: -1em; }",
  negativeMargin: "body { margin: -30px; } p { margin-left: -2em; }",
  wideBody: "body { width: 1400px; }",
  narrowBody: "body { width: 200px; }",
  hangingLines: ".chapter { margin-left: 2em; } p, pre, li, td { margin-left: 8em; text-indent: -8em; }",
  hangingFar: "p { margin-left: 11988pt; text-indent: -11988pt; }",
  hangingHeadings: "h1 { margin-left: 5em; text-indent: -5em; }",
  hugeMargin: ".chapter { margin-block-start: 1200px; }",
  hugePadding: ".chapter { padding-bottom: 1500px; }",
  noWrap: "p { white-space: nowrap; }",
  preformatted: "p { white-space: pre; }",
  transformed: ".chapter { transform: translateX(0); }",
  contained: ".chapter { contain: layout paint; overflow: clip; }",
  vertical: "html { writing-mode: vertical-rl; -epub-writing-mode: vertical-rl; }",
  verticalBody: "body { writing-mode: vertical-rl; }",
  rightToLeft: "body { direction: rtl; }",
  rightToLeftRoot: "html { direction: rtl; }",
  hugeText: "p { font-size: 300px; line-height: 1; }",
  tinyText: "html { font-size: 1px; }",
  borderBox: "* { box-sizing: border-box; margin: 0; padding: 0; }",
  rootPadding: "html { padding: 10%; margin: 5%; }",
  zoomed: "body { zoom: 1.5; }",
} as const;
export type Style = keyof typeof STYLES;

/** How a chapter's text is put into its page. */
export const WRAPS = {
  plain: "paragraphs of the body",
  box: "paragraphs in a box",
  deep: "a box in a box, sixty deep",
  table: "all of it in one table cell",
  rows: "a table row for each paragraph",
  section: "a section with a heading",
  lines: "one paragraph, its lines broken by hand",
  bare: "text of the body itself, with no element",
  list: "a list",
  pre: "a code listing",
  quote: "a quotation",
  inline: "paragraphs in an inline element",
  link: "a link around each paragraph, without an end to go to",
} as const;
export type Wrap = keyof typeof WRAPS;

/** What else stands in a chapter. */
export const EXTRAS = [
  ...(["emptyParagraphs", "picture", "tallPicture", "missingPicture", "svgCover"] as const),
  ...(["longWord", "wideTable", "longWideTable", "rule", "aside", "base", "comment"] as const),
];
export type Extra = (typeof EXTRAS)[number];

export type MessyChapter = {
  fault: FileFault | null;
  wrap: Wrap;
  styles: Style[];
  extras: Extra[];
  /** Paragraphs, and letters in each. */
  paragraphs: number;
  length: number;
  script: "latin" | "han" | "arabic";
  linear: boolean;
  /** Entries of the table of contents that point into it: its start, a place in it, or a place that is not there. */
  toc: ("start" | "middle" | "inline" | "nowhere")[];
};

/** What can be wrong with the package around the chapters. */
export const PACKAGE_FAULTS = {
  noToc: "it has no table of contents",
  brokenNav: "its navigation document is no XML",
  tocToNowhere: "its table of contents names files that are not there",
  badEscape: "its table of contents has a percent sign that escapes nothing",
  tocBackwards: "its table of contents runs backwards",
  spineToNowhere: "its reading order names an item the manifest lacks",
  encodedNames: "its file names have spaces, Chinese and percent signs",
  noMimetype: "it lacks the mimetype entry",
  deepFolders: "its files lie in folders above and below the package",
  brokenDisplayOptions: "its iBooks display options are no XML",
  rightToLeft: "its pages turn to the right",
  noNamespace: "its package document declares no namespace",
  nothingLinear: "nothing of its reading order is linear",
  pictureInSpine: "a picture stands in its reading order",
  svgInSpine: "a drawing stands in its reading order",
  upperExtension: "its first page is named in capitals",
  bareAmpersand: "its package document has a bare & and an HTML entity",
  missingPrefix: "its package document uses a prefix it does not declare",
  backslashes: "its archive names its folders with backslashes",
  damagedStyles: "its stylesheet in the archive is damaged",
  declarationSpace: "its package document starts with white space",
} as const;
export type PackageFault = keyof typeof PACKAGE_FAULTS;

export type MessyBook = { title: string; faults: PackageFault[]; chapters: MessyChapter[] };

/** A book, and the page it is read on. */
export type MessyReading = {
  book: MessyBook;
  mode: "paginated-single" | "paginated-double" | "scroll";
  width: number;
  height: number;
};

const WORDS = {
  latin: "the river ran on past the mill and nobody on the bank spoke for a while".split(" "),
  han: "这是一本中文书我们在阅读时使用自己喜欢的字体".split(""),
  arabic: "هذا كتاب عربي نقرأ به الخط الذي نحب".split(" "),
};

/** Each paragraph opens and ends with a mark of its own, so a test can look for it. */
export const markOf = (chapter: number, paragraph: number, end: "a" | "z" = "a") => `c${chapter}p${paragraph}${end}`;

function paragraphText(chapter: number, paragraph: number, { script, length }: MessyChapter): string {
  const words = WORDS[script];
  const space = script === "han" ? "" : " ";
  let text = "";
  for (let at = paragraph; text.length < length; at++) text += words[at % words.length]! + space;
  return `${markOf(chapter, paragraph)} ${text.trim()} ${markOf(chapter, paragraph, "z")}`;
}

const SVG = (width: number, height: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="#456"/></svg>`;
/** A grey pixel. */
const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg=="),
  (letter) => letter.charCodeAt(0),
);

function bodyOf(chapter: MessyChapter, index: number): string {
  const texts = Array.from({ length: chapter.paragraphs }, (_, at) => paragraphText(index, at, chapter));
  const middle = Math.floor(texts.length / 2);
  const p = (text: string, at: number, tag = "p") =>
    `<${tag}${at === middle ? ` id="middle"` : ""}>${at === middle ? `<span id="inline">${text}</span>` : text}</${tag}>`;
  const paragraphs = texts.map((text, at) => p(text, at)).join("\n");
  const wraps: Record<Wrap, () => string> = {
    plain: () => paragraphs,
    box: () => `<div class="chapter">${paragraphs}</div>`,
    deep: () => `${`<div>`.repeat(59)}<div class="chapter">${paragraphs}</div>${"</div>".repeat(59)}`,
    table: () => `<table class="chapter"><tr><td>${paragraphs}</td></tr></table>`,
    rows: () => `<table class="chapter">${texts.map((text, at) => `<tr>${p(text, at, "td")}</tr>`).join("")}</table>`,
    section: () => `<section class="chapter"><h1>Chapter ${index}</h1>${paragraphs}</section>`,
    lines: () => `<p class="chapter" id="middle"><span id="inline">${texts.join("<br/>")}</span></p>`,
    bare: () => texts.join("<br/>\n"),
    list: () => `<ul class="chapter">${texts.map((text, at) => p(text, at, "li")).join("")}</ul>`,
    pre: () => `<pre class="chapter">${texts.join("\n")}</pre>`,
    quote: () => `<blockquote class="chapter">${paragraphs}</blockquote>`,
    inline: () => `<span class="chapter">${paragraphs}</span>`,
    link: () => `<div class="chapter">${texts.map((text, at) => p(`<a href="#gone">${text}</a>`, at)).join("")}</div>`,
  };
  const before: string[] = [];
  const after: string[] = [];
  for (const extra of chapter.extras) {
    if (extra === "emptyParagraphs") after.push("<div>\u00a0</div>".repeat(5), "<p></p>".repeat(20));
    if (extra === "picture") before.push(`<p><img src="picture.png" alt="" width="300" height="200"/></p>`);
    if (extra === "tallPicture") before.push(`<div><img src="tall.svg" alt=""/></div>`);
    if (extra === "missingPicture") before.push(`<p><img src="gone.jpg" alt=""/></p>`);
    if (extra === "svgCover")
      before.push(
        `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100%" height="100%" viewBox="0 0 600 800"><image width="600" height="800" xlink:href="picture.png"/></svg>`,
      );
    if (extra === "longWord") after.push(`<p>https://example.com/${"path".repeat(80)}</p>`);
    if (extra === "wideTable")
      after.push(`<table width="1800"><tr>${"<td width='200'>cell</td>".repeat(9)}</tr></table>`);
    if (extra === "longWideTable")
      after.push(
        `<table width="1800">${Array.from({ length: 40 }, (_, row) => `<tr>${`<td width='200'>cell ${row}</td>`.repeat(9)}</tr>`).join("")}</table>`,
      );
    if (extra === "rule") after.push("<hr/>");
    if (extra === "aside")
      after.push(`<div style="position: absolute; right: 0; bottom: 0">${markOf(index, 999)}</div>`);
    if (extra === "comment") before.push("<!-- a comment -- with dashes -->".replace(" -- ", " - "));
  }
  return [...before, wraps[chapter.wrap](), ...after].join("\n");
}

function chapterFile(chapter: MessyChapter, index: number, stylesheet: string | null): Uint8Array {
  const { fault } = chapter;
  const css = chapter.styles.map((style) => STYLES[style]).join("\n");
  const body = fault === "blank" ? "" : bodyOf(chapter, index);
  const broken = fault === "entities" || fault === "emptyTitle" || fault === "emptyScript";
  const title = fault === "emptyTitle" ? "<title/>" : `<title>Chapter ${index}</title>`;
  const head = [
    title,
    fault === "emptyScript" ? `<script type="text/javascript" src="gone.js"/>` : "",
    chapter.extras.includes("base") ? `<base href="http://example.com/"/>` : "",
    stylesheet ? `<link rel="stylesheet" type="text/css" href="${stylesheet}"/>` : "",
    `<style type="text/css">${css}</style>`,
  ].join("");
  const html = (inner: string) =>
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head>${head}</head>${inner}</html>`;
  const encoding = fault === "utf16" ? "utf-16" : "utf-8";
  const declaration = `<?xml version="1.0" encoding="${encoding}"?>\n`;
  let text =
    declaration + html(fault === "noBody" ? "" : `<body>${body}${broken ? "<p>Fish&nbsp;& chips</p>" : ""}</body>`);
  if (fault === "lateDeclaration") text = `\n  ${text}`;
  if (fault === "controlCharacter") text = text.replace("</body>", "<p>a\u000bb</p></body>");
  if (fault === "unclosed") text = text.replaceAll("<br/>", "<br>").replaceAll("</p>", "").replaceAll("<hr/>", "<hr>");
  if (fault === "truncated") text = text.slice(0, text.lastIndexOf(" ", Math.floor(text.length * 0.8)));
  if (fault === "empty") text = "";
  if (fault === "utf16") {
    const bytes = new Uint8Array(2 + text.length * 2);
    bytes.set([0xff, 0xfe]);
    new Uint16Array(bytes.buffer, 2).set(Array.from({ length: text.length }, (_, at) => text.charCodeAt(at)));
    return bytes;
  }
  return strToU8(text);
}

/** What of each chapter a reader must come across: the marks that its faults leave in it. */
export function readableMarks(book: MessyBook): string[] {
  return book.chapters.flatMap((chapter, index) => {
    if (!chapter.linear && !book.faults.includes("nothingLinear")) return [];
    const { fault } = chapter;
    if (fault && ([...UNREADABLE, "empty", "blank", "noBody"] as FileFault[]).includes(fault)) return [];
    // What is left of a file cut short ends somewhere; its first words do not.
    if (fault === "truncated") return chapter.paragraphs > 1 ? [markOf(index, 0)] : [];
    return Array.from({ length: chapter.paragraphs }, (_, at) => [markOf(index, at), markOf(index, at, "z")]).flat();
  });
}

export function messyEpub(book: MessyBook): Uint8Array {
  const has = (fault: PackageFault) => book.faults.includes(fault);
  const folder = has("deepFolders") ? "OPS/package/" : "OPS/";
  const up = has("deepFolders") ? "../text/one/" : "";
  const inText = has("deepFolders") ? "OPS/text/one/" : "OPS/";
  const nameOf = (index: number) =>
    has("encodedNames")
      ? `第 ${index} 章 100%.xhtml`
      : has("upperExtension") && index === 0
        ? "COVER.XHTML"
        : `c${index}.xhtml`;
  const hrefOf = (index: number) => up + encodeURIComponent(nameOf(index));

  const files: Record<string, Uint8Array | string> = {};
  if (!has("noMimetype")) files.mimetype = "application/epub+zip";
  files["META-INF/container.xml"] =
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="${folder}package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  if (has("brokenDisplayOptions"))
    files["META-INF/com.apple.ibooks.display-options.xml"] =
      `<display_options><platform name="*"><option name="fixed-layout">false</platform>`;

  const items: string[] = [];
  const refs: string[] = [];
  const corrupt: string[] = [];
  for (const [index, chapter] of book.chapters.entries()) {
    const { fault } = chapter;
    const type =
      fault === "asHtml" ? "text/html" : fault === "asText" ? "text/x-oeb1-document" : "application/xhtml+xml";
    items.push(`<item id="c${index}" href="${hrefOf(index)}" media-type="${type}"/>`);
    const ref = `<itemref idref="c${index}"${chapter.linear && !has("nothingLinear") ? "" : ` linear="no"`}/>`;
    refs.push(ref);
    if (fault === "twice") refs.push(ref);
    const path = inText + (fault === "otherCase" ? nameOf(index).toUpperCase() : nameOf(index));
    if (fault === "corrupt") corrupt.push(path);
    if (fault !== "missing") files[path] = chapterFile(chapter, index, has("damagedStyles") ? "book.css" : null);
  }
  if (has("damagedStyles")) {
    items.push(`<item id="styles" href="${up}book.css" media-type="text/css"/>`);
    files[`${inText}book.css`] = Object.values(STYLES).join("\n");
  }
  const linear = has("nothingLinear") ? ` linear="no"` : "";
  if (has("spineToNowhere")) refs.splice(1, 0, `<itemref idref="nobody"${linear}/>`);
  if (has("pictureInSpine")) refs.splice(1, 0, `<itemref idref="picture"${linear}/>`);
  if (has("svgInSpine")) refs.splice(1, 0, `<itemref idref="tall"${linear}/>`);
  items.push(`<item id="picture" href="${up}picture.png" media-type="image/png"/>`);
  items.push(`<item id="tall" href="${up}tall.svg" media-type="image/svg+xml"/>`);
  files[`${inText}picture.png`] = PNG;
  files[`${inText}tall.svg`] = SVG(300, 4000);

  const places = { start: "", middle: "#middle", inline: "#inline", nowhere: "#gone" };
  const entries = book.chapters.flatMap((chapter, index) =>
    chapter.toc.map((place, at) => `<li><a href="${hrefOf(index)}${places[place]}">Chapter ${index}.${at}</a></li>`),
  );
  if (has("tocBackwards")) entries.reverse();
  if (has("tocToNowhere")) entries.splice(1, 0, `<li><a href="gone.xhtml#x">Gone</a></li>`);
  if (has("badEscape")) entries.push(`<li><a href="100%.xhtml#50%">A hundred</a></li>`);
  if (!has("noToc")) {
    items.push(`<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`);
    files[`${folder}nav.xhtml`] =
      `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol>${entries.join("")}${has("brokenNav") ? "<li>" : ""}</ol></nav></body></html>`;
  }
  const namespaces = has("noNamespace") ? "" : ` xmlns="http://www.idpf.org/2007/opf"`;
  files[`${folder}package.opf`] =
    `${has("declarationSpace") ? "\n" : ""}<?xml version="1.0"?><package${namespaces} xmlns:dc="http://purl.org/dc/elements/1.1/" unique-identifier="uid" version="3.0"><metadata><dc:identifier id="uid">messy</dc:identifier><dc:title>${book.title}${has("bareAmpersand") ? " & Sons&nbsp;&copy;" : ""}</dc:title>${has("missingPrefix") ? `<meta opf:name="x" content="y"/>` : ""}<dc:language>en</dc:language></metadata><manifest>${items.join("")}</manifest><spine${has("rightToLeft") ? ` page-progression-direction="rtl"` : ""}>${refs.join("")}</spine></package>`;

  const zippable: Zippable = {};
  // Stored, so the bytes to damage are the entry's own.
  const entryOf = (path: string) => (has("backslashes") && path.startsWith("OPS/") ? path.replaceAll("/", "\\") : path);
  for (const [path, data] of Object.entries(files))
    zippable[entryOf(path)] = [
      typeof data === "string" ? strToU8(data) : data,
      { level: corrupt.includes(path) ? 0 : 6 },
    ];
  const zip = zipSync(zippable);
  if (has("damagedStyles")) corrupt.push(`${inText}book.css`);
  for (const path of corrupt) damage(zip, entryOf(path));
  return zip;
}

/** Overwrite part of a stored entry, so that it no longer adds up to its checksum. */
function damage(zip: Uint8Array, path: string): void {
  const name = strToU8(path);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  for (let at = 0; at + 30 + name.length < zip.length; at++) {
    if (view.getUint32(at, true) !== 0x04034b50 || view.getUint16(at + 26, true) !== name.length) continue;
    if (!name.every((byte, index) => zip[at + 30 + index] === byte)) continue;
    const data = at + 30 + name.length + view.getUint16(at + 28, true);
    zip.fill(0xff, data + 40, data + 80);
    return;
  }
  throw new Error(`No entry ${path} to damage`);
}

/** A chapter with nothing wrong, several pages long. */
export const SOUND_CHAPTER: MessyChapter = {
  ...{ fault: null, wrap: "box", styles: [], extras: [], paragraphs: 8, length: 420 },
  ...{ script: "latin", linear: true, toc: ["start"] },
};

/** A chapter under one stylesheet. Where a letter is as tall as the page, a few words are pages enough. */
export const styledChapter = (style: Style): Partial<MessyChapter> => ({
  styles: [style],
  ...(style === "hugeText" ? { length: 20 } : {}),
});

/** Every kind of mess by itself: a book of three chapters with it in the middle one. */
export function* eachMess(): Generator<[string, MessyBook]> {
  const book = (chapter: Partial<MessyChapter>, faults: PackageFault[] = []): MessyBook => ({
    title: "A Messy Book",
    faults,
    chapters: [SOUND_CHAPTER, { ...SOUND_CHAPTER, ...chapter }, SOUND_CHAPTER],
  });
  const keys = <T extends string>(table: Record<T, string>) => Object.keys(table) as T[];
  for (const fault of keys<FileFault>(FILE_FAULTS)) yield [`file ${fault}`, book({ fault })];
  for (const style of keys<Style>(STYLES)) yield [`style ${style}`, book(styledChapter(style))];
  for (const wrap of keys<Wrap>(WRAPS)) yield [`text ${wrap}`, book({ wrap })];
  for (const extra of EXTRAS) yield [`with ${extra}`, book({ extras: [extra] })];
  for (const fault of keys<PackageFault>(PACKAGE_FAULTS)) yield [`package ${fault}`, book({}, [fault])];
}

/** In words, for a failure's report. */
export function describeMessyBook(book: MessyBook): string {
  const lines: string[] = book.faults.map((fault) => PACKAGE_FAULTS[fault]);
  for (const [index, { fault, wrap, styles, extras, linear }] of book.chapters.entries())
    lines.push(
      `chapter ${index}: ${[fault && FILE_FAULTS[fault], WRAPS[wrap], ...styles.map((style) => STYLES[style]), ...extras, linear ? "" : "not linear"].filter(Boolean).join("; ")}`,
    );
  return lines.join("\n");
}
