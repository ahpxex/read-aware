/** The texts and pictures the books are made of, as they were downloaded (README.md says from where). */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

const { JSDOM } = createRequire(join(import.meta.dir, "../../../apps/web/package.json"))("jsdom");

/** Where the downloads and the raw captures are kept: too large for the repository. */
export const WORK = process.env.READAWARE_PICTURES_DIR ?? join(homedir(), "Documents/readaware-illustrations");
export const work = (...path: string[]) => join(WORK, ...path);

/** The books of the App Store pictures (marketing/app-store): Project Gutenberg's, and Wikisource's as EPUB. */
export const shelf = (name: string) => join(homedir(), "Documents/readaware-app-store/work/books", `${name}.epub`);

export const parse = (html: string): Element => new JSDOM(html).window.document.body;

/** A page of Wikisource, as its API's `action=parse` answered, without editors' notes and variant readings. */
export function wikisource(name: string): Element {
  const { parse } = JSON.parse(readFileSync(work("wikisource", `${name}.json`), "utf8")) as { parse: { text: string } };
  const page = new JSDOM(parse.text).window.document.querySelector(".mw-parser-output") as Element;
  for (const extra of page.querySelectorAll(
    "style, script, link, sup, table, .mw-editsection, .noprint, .ws-noexport, #headerContainer, .licenseContainer, span[tabindex] > span",
  ))
    extra.remove();
  return page;
}

/** A page of Aozora Bunko, with its readings (ruby). */
export function aozora(name: string): Element {
  const html = new TextDecoder("shift_jis").decode(readFileSync(work("aozora", `${name}.html`)));
  return new JSDOM(html).window.document.querySelector(".main_text") as Element;
}

/** An element's text as lines: what `<br>` and paragraphs part. */
export function lines(element: Element): string[] {
  const copy = element.cloneNode(true) as Element;
  for (const br of copy.querySelectorAll("br")) br.replaceWith("\u0001");
  return (copy.textContent ?? "")
    .replace(/[\t\r\n\u00a0 ]+/g, " ")
    .split("\u0001")
    .map((line) => line.trim());
}

/** A poem's stanzas from its lines, parted by the empty ones. */
export function stanzas(all: readonly string[]): string[][] {
  const out: string[][] = [[]];
  for (const line of all) {
    if (line) out.at(-1)!.push(line);
    else if (out.at(-1)!.length > 0) out.push([]);
  }
  return out.filter((stanza) => stanza.length > 0);
}

/** A picture's bytes: `art/<name>.{jpg,png}`. */
export function art(name: string): { name: string; bytes: Uint8Array } | undefined {
  const file =
    existsSync(work("art")) && readdirSync(work("art")).find((entry) => /^(.+)\.(jpg|png)$/.exec(entry)?.[1] === name);
  return file ? { name: file, bytes: new Uint8Array(readFileSync(work("art", file))) } : undefined;
}
