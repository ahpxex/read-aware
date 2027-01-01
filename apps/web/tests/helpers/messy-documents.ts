/** Word processors' files, pages saved from the web and plain text as they come. */
import { strToU8, zipSync, type Zippable } from "fflate";
import { solidPng } from "../fixtures/solid-png";
import { encodeLegacy } from "./legacy-encodings";
import { cutShort, messyFormat, type MessyFile } from "./messy-format";
import { chaptersOf, marksOf, markOf, openingOf, type PlainText, type Script } from "./messy-text";
import { damageEntry, withoutDirectory } from "./zip-damage";

const PICTURE = solidPng(300, 200, [60, 120, 90]);
const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

function utf16(text: string, mark: boolean, little = true): Uint8Array {
  const units = Array.from({ length: text.length }, (_, at) => text.charCodeAt(at));
  if (mark) units.unshift(0xfeff);
  const bytes = new Uint8Array(units.length * 2);
  const view = new DataView(bytes.buffer);
  for (const [at, unit] of units.entries()) view.setUint16(at * 2, unit, little);
  return bytes;
}

/** What is wrong with the XML of either kind of package. */
const PACKAGE_FAULTS = {
  ampersand: "its XML has a bare & and a control character",
  cutText: "its text is cut short inside the package",
  brokenPicture: "a picture's bytes in the package are damaged",
  lostPicture: "it refers to a picture that is not there",
  backslashes: "its parts are named with backslashes",
  otherCase: "its parts are named in other capitals",
  cutShort: "the file is cut short",
  noDirectory: "its package lost the list of its parts",
  noStyles: "it has its text and nothing else",
  strangeParts: "its text has elements no reader knows, with text in them",
} as const;
type PackageFault = keyof typeof PACKAGE_FAULTS;

function packageOf(
  files: Record<string, string | Uint8Array>,
  content: string,
  picture: string,
  has: (fault: PackageFault) => boolean,
): Uint8Array {
  const entry = (name: string) => {
    const cased = has("otherCase") ? name.replace(/[^/]+$/, (base) => base[0]!.toUpperCase() + base.slice(1)) : name;
    return has("backslashes") ? cased.replaceAll("/", "\\") : cased;
  };
  const entries: Zippable = {};
  for (const [name, data] of Object.entries(files)) {
    if (has("noStyles") && name !== content && !/rels|Types|mimetype|manifest/.test(name)) continue;
    if (has("lostPicture") && name === picture) continue;
    let text = data;
    if (typeof text === "string" && name === content) {
      if (has("ampersand")) text = text.replace("Chapter 1", "Chapter 1 & on \u0001");
      if (has("cutText")) text = text.slice(0, text.indexOf(markOf(2, 1)));
    }
    entries[entry(name)] = [typeof text === "string" ? strToU8(text) : text, { level: 6 }];
  }
  const zip = zipSync(entries);
  if (has("brokenPicture") && entry(picture) in entries) damageEntry(zip, entry(picture));
  if (has("cutShort")) return cutShort(zip, 0.7);
  return has("noDirectory") ? withoutDirectory(zip) : zip;
}

/** The marks before the cut. */
const beforeCut = (text: PlainText, has: (fault: PackageFault) => boolean) =>
  has("cutText") ? marksOf({ ...text, chapters: 2 }) : marksOf(text);

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
export const DOCX = messyFormat({
  faults: {
    ...PACKAGE_FAULTS,
    openField: "a field in it is begun and never ended",
    moved: "a paragraph was moved with the changes tracked",
    shapes: "it has text in shapes, controls and formulas",
    noHeadings: "it has no headings",
    noRelations: "the list of its relations is missing",
    endlessStyles: "its styles are each based on the other",
    oldWord: "it is a page of the web called .docx",
  },
  make(text: PlainText, has): MessyFile {
    const name = "Messy Letter.docx";
    const words = beforeCut(text, has);
    const chapters = chaptersOf(text);
    if (has("oldWord")) {
      const html = `<html><head><title>${text.title ?? "Letter"}</title></head><body>${chapters
        .flat()
        .map((p) => `<p>${p}</p>`)
        .join("")}</body></html>`;
      return { name, bytes: strToU8(html), words };
    }
    const run = (inner: string) => `<w:r>${inner}</w:r>`;
    const t = (value: string) => `<w:t xml:space="preserve">${escape(value)}</w:t>`;
    const p = (inner: string, style = "") =>
      `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}${inner}</w:p>`;
    const drawing = `<w:drawing><wp:inline><wp:extent cx="1905000" cy="1270000"/><wp:docPr id="1" name="p" descr="a picture"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId5"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
    const body = chapters
      .map((paragraphs, chapter) => {
        const parts = [
          ...(has("noHeadings") ? [] : [p(run(t(`Chapter ${chapter}`)), "Heading1")]),
          p(run(drawing)),
          ...paragraphs.map((paragraph) => p(run(t(paragraph)))),
        ];
        if (chapter !== 1) return parts.join("");
        if (has("openField"))
          parts.splice(
            2,
            0,
            p(`${run(`<w:fldChar w:fldCharType="begin"/>`)}${run(`<w:instrText> PAGEREF x </w:instrText>`)}`),
          );
        if (has("moved")) {
          parts.push(`<w:moveFromRangeStart w:id="7" w:name="move"/>`);
          parts.push(p(`<w:moveFrom w:id="8">${run(`<w:delText>gone-text</w:delText>`)}</w:moveFrom>`));
          parts.push(p(`<w:moveTo w:id="9">${run(t("moved-text"))}</w:moveTo>`));
          words.push("moved-text");
        }
        if (has("shapes")) {
          const box = (inner: string) => `<w:txbxContent>${p(run(t(inner)))}</w:txbxContent>`;
          parts.push(
            p(
              run(
                `<mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><a:graphic><a:graphicData><wps:wsp><wps:txbx>${box("shape-text")}</wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape><v:textbox>${box("shape-text")}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent>`,
              ),
            ),
            p(
              run(
                `<mc:AlternateContent><mc:Fallback><w:pict><v:shape><v:textbox>${box("fallback-text")}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent>`,
              ),
            ),
            `<w:sdt><w:sdtContent>${p(run(t("control-text")))}</w:sdtContent></w:sdt>`,
            p(`<m:oMath><m:r><m:t>formula-text</m:t></m:r></m:oMath>`),
            `<w:tbl><w:tr><w:tc>${p(run(t("cell-text")))}<w:tbl><w:tr><w:tc>${p(run(t("inner-cell")))}</w:tc></w:tr></w:tbl></w:tc></w:tr></w:tbl>`,
          );
          words.push("shape-text", "fallback-text", "control-text", "formula-text", "cell-text", "inner-cell");
        }
        if (has("strangeParts")) {
          parts.push(`<w:customXml><w:smartTag>${p(run(t("smart-text")))}</w:smartTag></w:customXml>`);
          parts.push(p(`<w:smartTag>${run(t("tag-text"))}</w:smartTag><w:odd>${run(t("odd-text"))}</w:odd>`));
          words.push("smart-text", "tag-text", "odd-text");
        }
        return parts.join("");
      })
      .join("");
    const namespaces = `xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"`;
    const rels = "http://schemas.openxmlformats.org/package/2006/relationships";
    const type = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const based = (id: string, on: string) =>
      `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${id === "Heading1" ? "heading 1" : id}"/><w:basedOn w:val="${on}"/></w:style>`;
    const files: Record<string, string | Uint8Array> = {
      "[Content_Types].xml": `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>`,
      "_rels/.rels": `<?xml version="1.0"?><Relationships xmlns="${rels}"><Relationship Id="rId1" Type="${type}/officeDocument" Target="word/document.xml"/></Relationships>`,
      "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document ${namespaces}><w:body>${body}<w:sectPr/></w:body></w:document>`,
      "word/styles.xml": `<?xml version="1.0"?><w:styles xmlns:w="${W}">${has("endlessStyles") ? based("Heading1", "Other") + based("Other", "Heading1") : based("Heading1", "Normal")}</w:styles>`,
      "word/_rels/document.xml.rels": `<?xml version="1.0"?><Relationships xmlns="${rels}"><Relationship Id="rId5" Type="${type}/image" Target="media/image1.png"/></Relationships>`,
      "word/media/image1.png": PICTURE,
    };
    if (has("noRelations")) {
      delete files["_rels/.rels"];
      delete files["word/_rels/document.xml.rels"];
    }
    return {
      name,
      bytes: packageOf(files, "word/document.xml", "word/media/image1.png", has),
      words: has("cutShort") ? [] : words,
      ...(has("cutShort") ? { hopeless: "maybe" as const } : {}),
    };
  },
});

export const ODT = messyFormat({
  faults: {
    ...PACKAGE_FAULTS,
    shapes: "it has text in shapes and frames of their own",
    flat: "it is a flat file, all in one XML",
  },
  make(text: PlainText, has): MessyFile {
    const words = beforeCut(text, has);
    const ns = ["office", "text", "table", "style", "meta"]
      .map((name) => `xmlns:${name}="urn:oasis:names:tc:opendocument:xmlns:${name}:1.0"`)
      .concat(
        `xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"`,
        `xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"`,
        `xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"`,
        `xmlns:xlink="http://www.w3.org/1999/xlink"`,
        `xmlns:dc="http://purl.org/dc/elements/1.1/"`,
      )
      .join(" ");
    const p = (inner: string) => `<text:p text:style-name="Standard">${inner}</text:p>`;
    const picture = `<draw:frame svg:width="5cm"><draw:image xlink:href="Pictures/one.png"/></draw:frame>`;
    const body = chaptersOf(text)
      .map((paragraphs, chapter) => {
        const parts = [`<text:h text:outline-level="1">Chapter ${chapter}</text:h>`, p(picture), ...paragraphs.map(p)];
        if (chapter === 1 && has("shapes")) {
          parts.push(
            p(`<draw:custom-shape>${p("shape-text")}</draw:custom-shape>`),
            `<draw:frame><draw:text-box>${p("box-text")}<table:table><table:table-row><table:table-cell>${p("boxed-cell")}</table:table-cell></table:table-row></table:table></draw:text-box></draw:frame>`,
            p(
              `<draw:frame><draw:text-box>${p("inline-box")}<text:list><text:list-item>${p("boxed-item")}</text:list-item></text:list></draw:text-box></draw:frame>`,
            ),
            p(`<draw:g><draw:rect>${p("group-text")}</draw:rect></draw:g>`),
          );
          words.push("shape-text", "box-text", "boxed-cell", "inline-box", "boxed-item", "group-text");
        }
        if (chapter === 1 && has("strangeParts")) {
          parts.push(
            `<text:odd>${p("odd-text")}</text:odd>`,
            `<text:section><text:odd>${p("odder-text")}</text:odd></text:section>`,
          );
          words.push("odd-text", "odder-text");
        }
        return parts.join("");
      })
      .join("");
    const styles = `<office:automatic-styles><style:style style:name="Standard" style:family="paragraph"/></office:automatic-styles>`;
    const content = (root: string) =>
      `<?xml version="1.0" encoding="UTF-8"?><office:${root} ${ns} office:version="1.2"${root === "document" ? ` office:mimetype="application/vnd.oasis.opendocument.text"` : ""}>${styles}<office:body><office:text>${body}</office:text></office:body></office:${root}>`;
    if (has("flat")) return { name: "Messy Letter.odt", bytes: strToU8(content("document")), words };
    return {
      name: "Messy Letter.odt",
      bytes: packageOf(
        {
          mimetype: "application/vnd.oasis.opendocument.text",
          "content.xml": content("document-content"),
          "meta.xml": `<?xml version="1.0"?><office:document-meta ${ns}><office:meta><dc:title>${text.title ?? "Letter"}</dc:title></office:meta></office:document-meta>`,
          "Pictures/one.png": PICTURE,
        },
        "content.xml",
        "Pictures/one.png",
        has,
      ),
      words: has("cutShort") ? [] : words,
      ...(has("cutShort") ? { hopeless: "maybe" as const } : {}),
    };
  },
});

/** RTF as Word writes it: every letter outside ASCII by its number. */
const rtfText = (text: string) =>
  Array.from({ length: text.length }, (_, at) => text.charCodeAt(at))
    .map((unit) => (unit < 128 ? String.fromCharCode(unit) : `\\u${unit > 32767 ? unit - 65536 : unit}?`))
    .join("")
    .replace(/[{}]/g, "\\$&");

export const RTF = messyFormat({
  faults: {
    missingBrace: "its last brace is missing, and another inside",
    extraBrace: "it has a brace too many in the middle",
    cutShort: "the file is cut short",
    wrongBinary: "a picture says it is longer than the file",
    openDestination: "a part that is not for reading is never closed",
    strangeWords: "it has control words and groups no reader knows",
    brokenPicture: "a picture of it is garbage",
    shapes: "it has text in shapes and boxes",
    oldEncoding: "its letters are bytes of a code page",
    lineEnds: "it is broken into short lines",
    plainText: "it is plain text called .rtf",
    word: "it is a .docx called .rtf",
  },
  make(text: PlainText, has): MessyFile {
    const name = "Messy Letter.rtf";
    if (has("plainText")) return { name, bytes: strToU8(chaptersOf(text).flat().join("\n\n")), words: marksOf(text) };
    if (has("word")) return { ...(DOCX.make(text, []) as MessyFile), name };
    const given = has("oldEncoding") ? { ...text, script: "cyrillic" as const } : text;
    const words = [...marksOf(given), openingOf(given)];
    const encode = (value: string) =>
      has("oldEncoding")
        ? Array.from(encodeLegacy(value, "windows-1251"), (byte) =>
            byte < 128 ? String.fromCharCode(byte) : `\\'${byte.toString(16)}`,
          ).join("")
        : rtfText(value);
    const hex = Array.from(PICTURE, (byte) => byte.toString(16).padStart(2, "0")).join("");
    const parts = chaptersOf(given).map((paragraphs, chapter) => {
      const lines = [`{\\pard\\outlinelevel0\\b Chapter ${chapter}\\par}`];
      lines.push(...paragraphs.map((paragraph) => `\\pard\\plain ${encode(paragraph)}\\par`));
      lines.push(`{\\pict\\pngblip\\picw300\\pich200 ${has("brokenPicture") ? "zz not hex" : hex}}\\par`);
      if (chapter === 1) {
        if (has("missingBrace")) lines.push("{\\i a group that is not closed\\par");
        if (has("extraBrace")) lines.push("}\\par");
        if (has("wrongBinary")) lines.push("{\\pict\\pngblip\\bin99999999 abc}\\par");
        // A brace too many would close it, and nothing would tell it from a part that is whole.
        if (has("openDestination") && !has("extraBrace")) lines.push("{\\*\\generator Some Program;\\par");
        if (has("strangeWords"))
          lines.push("{\\*\\strange{\\odd 1}text that is not for reading}\\pard\\odder7 {\\oddest odd-text}\\par");
        if (has("shapes")) {
          lines.push(
            "{\\shp{\\*\\shpinst\\shpleft100{\\sp{\\sn shapeType}{\\sv 202}}{\\shptxt \\pard shape-text\\par}}{\\shprslt{\\*\\do\\dobxcolumn{\\dptxbxtext\\pard shape-text\\par}}}}\\par",
          );
          words.push("shape-text");
        }
      }
      return lines.join("\n");
    });
    let file = `{\\rtf1\\ansi${has("oldEncoding") ? "\\ansicpg1251" : "\\ansicpg1252"}\\deff0{\\fonttbl{\\f0\\froman${has("oldEncoding") ? "\\fcharset204" : ""} Times;}}{\\info{\\title ${text.title ?? "A Messy Letter"}}}\n${parts.join("\n")}\n}`;
    if (has("strangeWords")) words.push("odd-text");
    if (has("missingBrace")) file = file.slice(0, -1);
    if (has("lineEnds")) file = file.replace(/(.{70}) /g, "$1 \r\n");
    if (has("cutShort")) {
      const cut = file.indexOf(markOf(2, 1));
      return { name, bytes: strToU8(file.slice(0, cut)), words: marksOf({ ...given, chapters: 2 }) };
    }
    return { name, bytes: strToU8(file), words };
  },
});

export const MARKDOWN = messyFormat({
  faults: {
    openFence: "a block of code in it is never closed",
    html: "it has HTML in it, some of it not closed",
    frontMatter: "it begins with front matter that never ends",
    windowsLines: "its lines end as on Windows",
    oldEncoding: "it is written in GBK",
    noHeadings: "it has no headings",
    oneHeading: "its headings are all of the third rank",
    textBefore: "text stands before its first heading, and between rules",
    brokenTables: "its tables, links and footnotes are half there",
    escapes: "it is full of stars and underscores",
  },
  make(given: PlainText, has): MessyFile {
    const text = has("oldEncoding") ? { ...given, script: "han" as const } : given;
    const words = [...marksOf(text), openingOf(text)];
    const heading = has("oneHeading") ? "### " : "# ";
    let markdown = chaptersOf(text)
      .map((paragraphs, chapter) => {
        const parts = [...(has("noHeadings") ? [] : [`${heading}Chapter ${chapter}`]), ...paragraphs];
        if (chapter === 1) {
          if (has("html")) {
            parts.push(
              `<div align=center><b>html-text</div>\n\n<details><summary>summary-text</summary>\n\nunder-summary\n\n</details>\n\n<center>\n<p>open-text`,
              "after <br> html",
              "<!-- a comment never closed",
            );
            words.push("html-text", "summary-text", "open-text");
          }
          if (has("brokenTables")) {
            parts.push(
              `| a | b\n|---\n| cell-one | cell-two | cell-three |`,
              `[link-text](http://example.com`,
              `[^9]: lonely-note`,
              `![lost-picture](gone.png)`,
            );
            // A comment that never ends stands before it.
            if (!has("html")) words.push("link-text");
          }
          if (has("escapes")) {
            parts.push(`*star **stars ***more* __under_ \\* \\_ star-end`, `* * * *`, `_ _ _ x`);
            if (!has("html")) words.push("star-end");
          }
          if (has("openFence")) parts.push("```\ncode-text & <b>");
        }
        return parts.join("\n\n");
      })
      .join("\n\n");
    if (has("html")) {
      // What follows a comment that never ends may be hidden by it.
      for (const mark of marksOf(text)) if (!/^c[01]p/.test(mark)) words.splice(words.indexOf(mark), 1);
    }
    if (has("frontMatter")) markdown = `---\ntitle: ${text.title ?? "A Title"}\nno: end\n\n${markdown}`;
    if (has("textBefore")) {
      markdown = `before-text\n\n---\n\n${markdown}`;
      words.push("before-text");
    }
    if (has("windowsLines")) markdown = markdown.replaceAll("\n", "\r\n");
    return {
      name: "Messy Notes.md",
      bytes: has("oldEncoding") ? encodeLegacy(markdown, "gbk") : strToU8(markdown),
      words,
    };
  },
});

export const HTML = messyFormat({
  faults: {
    bareText: "text stands in its body outside any element",
    windows1251: "it is written in windows-1251, and says so",
    shiftJis: "it is written in Shift_JIS, and says so",
    saysNothing: "it is written in windows-1251, and does not say so",
    utf16: "it is written in UTF-16",
    unclosed: "its tags are not closed",
    noBody: "it is text and nothing else",
    inside: "its headings lie in boxes in boxes",
    afterEnd: "text stands after its end",
    frames: "it is a page of frames",
    script: "it writes itself with a script, and hides until that ran",
    oldTags: "it is made of fonts and centers and tables in tables",
    emptyHeadings: "its headings are empty",
    asXhtml: "it is XHTML with what no browser takes as XML",
  },
  make(given: PlainText, has): MessyFile {
    const script: Script =
      has("windows1251") || has("saysNothing") ? "cyrillic" : has("shiftJis") ? "kana" : given.script;
    const text = { ...given, script };
    const words = [...marksOf(text), openingOf(text)];
    const close = has("unclosed") ? "" : "</p>";
    const body = chaptersOf(text)
      .map((paragraphs, chapter) => {
        const heading = has("emptyHeadings") ? "<h1></h1>" : `<h1 id="c${chapter}">Chapter ${chapter}</h1>`;
        let inner = heading + paragraphs.map((paragraph) => `<p>${paragraph}${close}`).join("\n");
        if (has("bareText") && !has("oldTags") && !has("noBody")) {
          inner = `${heading}bare${chapter}-text and <b>bold${chapter}-text</b> after${paragraphs.map((paragraph) => `${paragraph}<br><br>`).join("\n")}`;
          words.push(`bare${chapter}-text`, `bold${chapter}-text`);
        }
        if (has("oldTags"))
          inner = `<center><font size=7>${heading}</font></center><table border=1><tr><td><table><tr><td>${paragraphs.map((paragraph) => `<font face=Arial>${paragraph}</font><p>`).join("")}</table></table>`;
        return has("inside") ? `<div><div class="post">${inner}</div></div>` : inner;
      })
      .join("\n");
    const charset = has("windows1251")
      ? "windows-1251"
      : has("saysNothing")
        ? null
        : has("shiftJis")
          ? "Shift_JIS"
          : "utf-8";
    const meta = charset ? `<meta http-equiv="Content-Type" content="text/html; charset=${charset}">` : "";
    const hide = has("script")
      ? `<style>body { opacity: 0; }</style><script>document.write("<p>written")</script>`
      : "";
    let html = `<!DOCTYPE html><html><head>${meta}<title>${text.title ?? "A Messy Page"}</title>${hide}</head><body>${body}</body></html>`;
    if (has("noBody")) html = chaptersOf(text).flat().join("\n<p>\n");
    if (has("frames"))
      html = `<html><head><title>${text.title ?? "F"}</title></head><frameset cols="20%,80%"><frame src="a.htm"><noframes><body>${body}</body></noframes></frameset></html>`;
    if (has("asXhtml"))
      html = `<?xml version="1.0"?><!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd"><html xmlns="http://www.w3.org/1999/xhtml"><head><title/><script src="gone.js"/></head><body>&nbsp;& ${body}</body></html>`;
    // Frames have nothing after them.
    if (has("afterEnd") && !has("frames")) {
      html += "after-end and more";
      words.push("after-end");
    }
    const bytes = has("utf16")
      ? utf16(html, true)
      : has("windows1251") || has("saysNothing")
        ? encodeLegacy(html, "windows-1251")
        : has("shiftJis")
          ? encodeLegacy(html, "shift_jis")
          : strToU8(html);
    return { name: has("asXhtml") ? "Messy Page.xhtml" : "Messy Page.html", bytes, words };
  },
});

/** Encodings text files are in, with the writing that is in them. */
const ENCODINGS = {
  gbk: ["gbk", "han"],
  big5: ["big5", "hant"],
  shiftJis: ["shift_jis", "kana"],
  eucKr: ["euc-kr", "hangul"],
  windows1251: ["windows-1251", "cyrillic"],
  koi8: ["koi8-r", "cyrillic"],
  windows1252: ["windows-1252", "accented"],
} as const satisfies Record<string, readonly [string, Script]>;

export const TEXT = messyFormat({
  faults: {
    gbk: "it is written in GBK",
    big5: "it is written in Big5",
    shiftJis: "it is written in Shift_JIS",
    eucKr: "it is written in EUC-KR",
    windows1251: "it is written in windows-1251",
    koi8: "it is written in KOI8-R",
    windows1252: "it is written in windows-1252",
    utf16: "it is written in UTF-16, without a mark that says so",
    utf16Big: "it is written in big-endian UTF-16, without a mark that says so",
    badBytes: "a few of its bytes are wrong",
    oneLine: "it has no line ends at all",
    noBlankLines: "it has no blank lines",
    shortLines: "it is broken into lines of a page's width",
    zeros: "it has NULs in it",
    oldMac: "its lines end as on an old Mac",
    markup: "it is full of < and &",
  },
  make(given: PlainText, has): MessyFile {
    const encodings = Object.keys(ENCODINGS) as Array<keyof typeof ENCODINGS>;
    const [encoding, script] = ENCODINGS[encodings.find((name) => has(name)) ?? "gbk"];
    const legacy = encodings.some((name) => has(name));
    const text: PlainText = { ...given, script: legacy ? script : given.script };
    const paragraphs = chaptersOf(text).flatMap((chapter, at) => [`Chapter ${at + 1}`, ...chapter]);
    let whole = paragraphs.join(has("noBlankLines") ? "\n" : "\n\n");
    if (has("shortLines")) whole = whole.replace(/(.{60,70}) /g, "$1\n");
    if (has("oneLine")) whole = `${"and so on. ".repeat(3000)} ${whole.replace(/\n+/g, " ")}`;
    if (has("markup")) whole = whole.replaceAll("the", "<the> & &amp;");
    if (has("zeros")) whole = whole.replace(/\n/g, "\0\n");
    if (has("oldMac")) whole = whole.replaceAll("\n", "\r");
    let bytes = legacy ? encodeLegacy(whole, encoding) : strToU8(whole);
    if (has("utf16") || has("utf16Big")) bytes = utf16(whole, false, has("utf16"));
    let words = marksOf(text);
    // A letter the reader can know the language by, beside the marks, which are the same in all of them.
    if (legacy) words.push(openingOf(text));
    if (has("badBytes")) {
      bytes = bytes.slice();
      for (const share of [0.3, 0.55, 0.8]) bytes[Math.floor(bytes.length * share)] = 0xff;
      // Three letters lost may be a mark's.
      words = words.slice(0, 2);
      if (legacy) words.push(openingOf(text));
    }
    return { name: "Messy Text.txt", bytes, words };
  },
});
