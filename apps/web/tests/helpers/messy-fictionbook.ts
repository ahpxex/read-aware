/** FictionBooks as they come: typed in by readers, in the encodings of their day, and mended by hand. */
import { strToU8, zipSync } from "fflate";
import { solidPng } from "../fixtures/solid-png";
import { windows1251 } from "./legacy-encodings";
import { messyFormat, type MessyFile } from "./messy-format";
import { chaptersOf, marksOf, openingOf, type PlainText } from "./messy-text";

const base64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));

export const FB2 = messyFormat({
  faults: {
    ampersand: "it has a bare & and HTML's entities",
    controlCharacter: "it has control characters in its text",
    lateDeclaration: "its XML declaration does not come first",
    noPrefix: "it uses a prefix it never declares",
    noNamespace: "it declares no namespace",
    unclosed: "a paragraph of it is not closed",
    crossed: "its tags are closed in the wrong order",
    cutShort: "the file is cut short",
    windows1251: "it is written in windows-1251",
    saysWindows1251: "it says it is windows-1251, and is UTF-8",
    utf16: "it is written in UTF-16",
    noSections: "its paragraphs lie in the body, without sections",
    bareText: "a section has text outside its paragraphs",
    strangeTags: "it has elements no FictionBook has, with text in them",
    richTexts: "it has poems, tables, citations and annotations, some where they may not be",
    lostPicture: "it refers to pictures that are not there",
    brokenPicture: "its pictures are garbage",
    emptySections: "it has sections with nothing in them",
    deepSections: "its sections lie forty deep",
    oneSection: "all of it is one section",
    zipped: "it is in a ZIP",
    zippedElse: "it is in a ZIP called .fb2, beside other files",
    emptyBody: "it has an empty body first",
    noBody: "it has no body",
  },
  make(given: PlainText, has): MessyFile {
    const text = has("windows1251") || has("saysWindows1251") ? { ...given, script: "cyrillic" as const } : given;
    const chapters = chaptersOf(text);
    const words = [openingOf(text), ...marksOf(text)];
    const p = (paragraph: string) => `<p>${paragraph}</p>`;
    const picture = `<image l:href="#pic${has("lostPicture") ? "-gone" : ""}.png"/>`;
    const sections = chapters.map((paragraphs, chapter) => {
      let inner = paragraphs.map(p).join("\n");
      if (chapter === 1) {
        if (has("ampersand")) inner += `<p>Fish & chips&nbsp;&mdash; &copy; 5 &lt; 6 & so on</p>`;
        if (has("controlCharacter")) inner += `<p>a\u000bb\u0001</p>`;
        if (has("unclosed")) inner = inner.replace("</p>", "");
        if (has("crossed")) inner += `<p><strong><emphasis>both</strong></emphasis></p>`;
        if (has("bareText")) {
          inner += `bare-start and more words bare-end`;
          words.push("bare-start", "bare-end");
        }
        if (has("strangeTags")) {
          inner += `<div><p>div-text</p></div><font color="red">font-text</font><p>before <u>u-text</u> after</p><br/>`;
          words.push("div-text", "font-text", "u-text");
        }
        if (has("richTexts")) {
          inner += `<poem><title><p>poem-title</p></title><epigraph><p>poem-epigraph</p></epigraph><stanza><v>verse <emphasis>verse-em</emphasis></v><p>verse-p</p></stanza><v>loose-verse</v><text-author>poem-author</text-author></poem><cite><p>cite-text</p><subtitle>cite-sub</subtitle><text-author>cite-author</text-author></cite><annotation><p>note-text</p></annotation><table><tr><td><p>cell-p</p></td><td>cell-bare</td></tr><p>table-p</p></table><subtitle>sub-text</subtitle>`;
          words.push(
            ..."poem-title poem-epigraph verse-em verse-p loose-verse poem-author cite-text cite-sub cite-author note-text cell-p cell-bare table-p sub-text".split(
              " ",
            ),
          );
        }
      }
      if (has("deepSections")) inner = `${"<section>".repeat(40)}${inner}${"</section>".repeat(40)}`;
      const empty = has("emptySections") ? "<section/><section><title/></section>" : "";
      if (has("noSections")) return `<title><p>Chapter ${chapter}</p></title>${inner}`;
      if (has("oneSection")) return inner;
      return `${empty}<section id="s${chapter}"><title><p>Chapter ${chapter}</p></title>${picture}${inner}</section>`;
    });
    const body = has("oneSection") ? `<section>${sections.join("")}</section>` : sections.join("");
    const encoding = has("windows1251") || has("saysWindows1251") ? "windows-1251" : has("utf16") ? "utf-16" : "utf-8";
    const namespace = has("noNamespace") ? "" : ` xmlns="http://www.gribuser.ru/xml/fictionbook/2.0"`;
    const prefix = has("noPrefix") ? "" : ` xmlns:l="http://www.w3.org/1999/xlink"`;
    const binary = has("brokenPicture") ? "@@@ this is no base64 @@@" : base64(solidPng(300, 200, [90, 60, 30]));
    let xml = `<?xml version="1.0" encoding="${encoding}"?>\n<FictionBook${namespace}${prefix}><description><title-info><genre>fiction</genre><author><first-name>Ada</first-name><last-name>Writer</last-name></author><book-title>${text.title ?? "A Messy FictionBook"}</book-title><lang>en</lang><coverpage>${picture}</coverpage></title-info></description>${has("emptyBody") ? "<body/>" : ""}${has("noBody") ? "" : `<body>${body}</body>`}<body name="notes"><section id="n1"><title><p>1</p></title><p>A note.</p></section></body><binary id="pic.png" content-type="image/png">${binary}</binary></FictionBook>`;
    if (has("noBody")) xml = xml.replace(/<body name.*<\/body>/s, "");
    if (has("lateDeclaration")) xml = `\n\n ${xml}`;
    if (has("cutShort")) xml = xml.slice(0, xml.indexOf("</body>") - 30);
    let bytes: Uint8Array = strToU8(xml);
    if (has("windows1251")) bytes = windows1251(xml);
    if (has("utf16")) {
      bytes = new Uint8Array(2 + xml.length * 2);
      const view = new DataView(bytes.buffer);
      for (const [at, unit] of [0xfeff, ...Array.from({ length: xml.length }, (_, i) => xml.charCodeAt(i))].entries())
        view.setUint16(at * 2, unit, true);
    }
    let name = "Messy FictionBook.fb2";
    if (has("zipped")) {
      name = "Messy FictionBook.fb2.zip";
      bytes = zipSync({ "book.fb2": bytes });
    }
    if (has("zippedElse")) bytes = zipSync({ "readme.txt": strToU8("read me"), "Книга/BOOK.FB2": bytes });
    if (has("noBody")) return { name, bytes, words: [], hopeless: true };
    return { name, bytes, words: has("cutShort") ? words.filter((word) => xml.includes(word)) : words };
  },
});
