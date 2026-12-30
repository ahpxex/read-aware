/**
 * Made-up libraries for load tests: EPUBs with their own titles, authors,
 * subjects, covers and text, the same for the same options. What a shelf of
 * ten thousand books costs shows only with ten thousand different books.
 */
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strToU8, zipSync, type Zippable } from "fflate";
import { seededRandom } from "../e2e/fault-proxy";
import { png } from "../e2e/images";

export interface LibraryOptions {
  /** How many books. */
  count: number;
  /** Chapters in each book. */
  chapters: number;
  /** Text in each book, in KB (thousands of characters). */
  kilobytes: number;
  /** Incompressible bytes added to each file, in MB, as scans and pictures are. */
  megabytes: number;
  seed: number;
}

export const DEFAULT_LIBRARY: Omit<LibraryOptions, "count"> = { chapters: 6, kilobytes: 30, megabytes: 0, seed: 1 };

/** A word that stands in one chapter of every hundredth book, and nowhere else. */
export const NEEDLE = "quicksilverine";
/** Which books hold `NEEDLE`. */
export const hasNeedle = (index: number) => index % 100 === 42;

const ADJECTIVES = "Silent Northern Forgotten Copper Restless Hollow Distant Winter Paper Broken Quiet Salt".split(" ");
const NOUNS = "Harbour Orchard Archive Lantern Meridian Garden River Engine Border Letter Mountain Clock".split(" ");
const CHINESE_ADJECTIVES = ["寂静的", "北方的", "遗忘的", "遥远的", "冬日的", "破碎的", "蓝色的", "漫长的"];
const CHINESE_NOUNS = ["港口", "果园", "档案", "灯塔", "花园", "河流", "边境", "来信", "山谷", "钟表"];
const GIVEN = "Ada Tomas Ines Viktor Mei Hana Omar Greta Louis Nadia Felix Rosa".split(" ");
const FAMILY = "Lindqvist Moreau Okafor Tanaka Petrov Alvarez Whitlock Novak Haddad Larsen".split(" ");
const CHINESE_AUTHORS = ["林知远", "沈若水", "周明川", "顾清秋", "陆云深", "许未央", "江晚舟"];
const SUBJECTS = "History Fiction Science Philosophy Travel Biography Economics Poetry Mathematics Art".split(" ");
const WORDS = (
  "the a of and to in that it was for on with as his her they at by from but not which their one all would there " +
  "house road water morning letter window silence memory voice garden winter engine harbour stone paper story light " +
  "walked opened remembered carried waited turned spoke crossed gathered answered returned listened followed held"
).split(" ");
const CHINESE_CHARACTERS =
  "的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处理世";

type Random = () => number;
const pick = <T>(random: Random, list: ArrayLike<T>): T => list[Math.floor(random() * list.length)]!;

export interface BookFacts {
  title: string;
  author: string;
  language: "en" | "zh";
  subject: string;
  series: { name: string; index: number } | null;
}

/** What book `index` of a library is called and who wrote it. */
export function bookFacts(index: number, seed: number): BookFacts {
  const random = seededRandom(seed * 1_000_003 + index);
  const chinese = index % 3 === 0;
  const number = String(index).padStart(5, "0");
  return {
    title: chinese
      ? `${pick(random, CHINESE_ADJECTIVES)}${pick(random, CHINESE_NOUNS)} ${number}`
      : `The ${pick(random, ADJECTIVES)} ${pick(random, NOUNS)} ${number}`,
    author: chinese
      ? `${pick(random, CHINESE_AUTHORS)}${Math.floor(random() * 40)}`
      : `${pick(random, GIVEN)} ${pick(random, FAMILY)} ${Math.floor(random() * 40)}`,
    language: chinese ? "zh" : "en",
    subject: pick(random, SUBJECTS),
    series: random() < 0.2 ? { name: `${pick(random, NOUNS)} Cycle`, index: 1 + Math.floor(random() * 9) } : null,
  };
}

function paragraph(random: Random, language: "en" | "zh", length: number): string {
  let text = "";
  if (language === "zh") {
    while (text.length < length) {
      const clause = 6 + Math.floor(random() * 12);
      for (let at = 0; at < clause; at++) text += pick(random, CHINESE_CHARACTERS);
      text += random() < 0.3 ? "。" : "，";
    }
    return text;
  }
  while (text.length < length) text += `${pick(random, WORDS)}${random() < 0.1 ? ". " : " "}`;
  return text.trim();
}

/** One EPUB 3 file. */
export function makeBook(index: number, options: Omit<LibraryOptions, "count">): Uint8Array {
  const facts = bookFacts(index, options.seed);
  const random = seededRandom(options.seed * 7_919 + index);
  const chapterLength = Math.ceil((options.kilobytes * 1_000) / options.chapters);
  const files: Zippable = {
    // First and uncompressed, as EPUB requires.
    mimetype: [strToU8("application/epub+zip"), { level: 0 }],
    "META-INF/container.xml": strToU8(
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    ),
  };
  const chapters = Array.from({ length: options.chapters }, (_, at) => `chapter-${at + 1}`);
  for (const [at, id] of chapters.entries()) {
    const paragraphs: string[] = [];
    for (let length = 0; length < chapterLength; length += 600) {
      paragraphs.push(`<p>${paragraph(random, facts.language, Math.min(600, chapterLength - length))}</p>`);
    }
    if (hasNeedle(index) && at === chapters.length >> 1) paragraphs.push(`<p>A vial of ${NEEDLE} stood there.</p>`);
    files[`OEBPS/${id}.xhtml`] = strToU8(
      `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${at + 1}</title></head><body><h1>Chapter ${at + 1}</h1>${paragraphs.join("")}</body></html>`,
    );
  }
  const shade = () => 40 + Math.floor(random() * 180);
  files["OEBPS/cover.png"] = [png(300, 450, [shade(), shade(), shade()]), { level: 0 }];
  files["OEBPS/nav.xhtml"] = strToU8(
    `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol>${chapters.map((id, at) => `<li><a href="${id}.xhtml">Chapter ${at + 1}</a></li>`).join("")}</ol></nav></body></html>`,
  );
  const series = facts.series
    ? `<meta property="belongs-to-collection" id="series">${facts.series.name}</meta><meta refines="#series" property="collection-type">series</meta><meta refines="#series" property="group-position">${facts.series.index}</meta>`
    : "";
  files["OEBPS/book.opf"] = strToU8(
    `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:readaware:sandbox:${options.seed}:${index}</dc:identifier><dc:title>${facts.title}</dc:title><dc:creator>${facts.author}</dc:creator><dc:language>${facts.language}</dc:language><dc:subject>${facts.subject}</dc:subject><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>${series}</metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>${chapters.map((id) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join("")}</manifest><spine>${chapters.map((id) => `<itemref idref="${id}"/>`).join("")}</spine></package>`,
  );
  if (options.megabytes > 0) {
    const padding = new Uint32Array(Math.ceil((options.megabytes * 1024 * 1024) / 4));
    for (let at = 0; at < padding.length; at++) padding[at] = Math.floor(random() * 4_294_967_296);
    files["OEBPS/plates.bin"] = [new Uint8Array(padding.buffer), { level: 0 }];
  }
  return zipSync(files, { level: 6, mtime: "2026-01-01T00:00:00Z" });
}

/**
 * The files of a library, written under `root` once and used again by every
 * device that asks for the same one.
 */
export function writeLibrary(root: string, options: LibraryOptions, log: (line: string) => void = () => {}): string[] {
  const { count, chapters, kilobytes, megabytes, seed } = options;
  const dir = join(root, `books-${count}-${chapters}x${kilobytes}k-${megabytes}m-${seed}`);
  const names = Array.from({ length: count }, (_, index) => `book-${String(index).padStart(5, "0")}.epub`);
  // Every book is looked for: the build cache of a CI run brings `target` back with some of its files left out.
  if (!names.every((name) => existsSync(join(dir, name)))) {
    log(`Writing ${count} books…`);
    // Under another name until complete, so a cut run is not taken for a library.
    const partial = `${dir}.partial`;
    rmSync(partial, { recursive: true, force: true });
    mkdirSync(partial, { recursive: true });
    for (const [index, name] of names.entries()) writeFileSync(join(partial, name), makeBook(index, options));
    rmSync(dir, { recursive: true, force: true });
    renameSync(partial, dir);
  }
  return names.map((name) => join(dir, name));
}
