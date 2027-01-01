import { describe, expect, test } from "bun:test";
import { strToU8, zipSync } from "fflate";
import { buildDocumentFoliateBook } from "@/features/reader/lib/document-book";
import { convertDocx } from "@/features/reader/lib/docx-document";
import { convertMarkdown, splitFrontMatter } from "@/features/reader/lib/markdown-document";
import { convertOdt } from "@/features/reader/lib/odt-document";
import { convertRtf } from "@/features/reader/lib/rtf-document";
import { buildHtmlFoliateBook } from "@/features/reader/lib/text-book";
import { withDom } from "./helpers/foliate-dom";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const DRAWING =
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const REL_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function docx(body: string, parts: Record<string, string | Uint8Array> = {}): Uint8Array {
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8("<Types/>"),
    "_rels/.rels": strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL_TYPE}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    "word/document.xml": strToU8(`<w:document ${W} ${R} ${DRAWING}><w:body>${body}</w:body></w:document>`),
  };
  for (const [name, value] of Object.entries(parts)) files[name] = typeof value === "string" ? strToU8(value) : value;
  return zipSync(files);
}

const p = (text: string, properties = "") =>
  `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ""}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

describe("document book assembly", () => {
  test("splits at top-level headings, links across sections and keeps notes out of the reading order", async () => {
    await withDom(async () => {
      const book = buildDocumentFoliateBook({
        language: "en",
        bodyHtml:
          '<h1>One</h1><p>See <a href="#target">there</a><a href="#fn-1" role="doc-noteref"><sup>1</sup></a>.</p><h1><a id="two"></a>Two</h1><p id="target">Here <img src="ra-resource:0" alt="dot"></p>',
        notesHtml: '<aside id="fn-1" role="doc-footnote"><p>A note.</p></aside>',
        resources: [{ mime: "image/png", read: async () => PNG }],
      });
      // No title of its own: the file name is the library's fallback, not the document's metadata.
      expect(book.metadata?.title).toBe("");
      expect(book.sections.map((section) => [section.id, section.linear])).toEqual([
        ["html-0", "yes"],
        ["html-1", "yes"],
        ["notes", "no"],
      ]);
      expect(book.toc?.map((item) => item.label)).toEqual(["One", "Two"]);

      // A link names an element; the book finds the section the split put it in.
      const raw = book.sections[0]!.resolveHref!("#target");
      const resolved = await book.resolveHref!(raw);
      expect(resolved?.index).toBe(1);
      const target = await book.sections[1]!.createDocument!();
      const anchor = resolved?.anchor;
      expect(typeof anchor === "function" ? anchor(target) : null).toBe(target.getElementById("target"));
      expect((await book.resolveHref!(book.sections[0]!.resolveHref!("#fn-1")))?.index).toBe(2);
      // A heading's own anchor survives its re-rendering as the section title: the link lands at the start.
      const toHeading = await book.resolveHref!("#two");
      expect(toHeading?.index).toBe(1);
      expect(book.isExternal!("https://example.com")).toBe(true);
      // Other schemes neither leave the book nor move within it.
      expect(book.isExternal!("javascript:alert(1)")).toBe(false);
      expect(await book.resolveHref!("file:///etc/passwd")).toBeUndefined();
      expect(book.isExternal!("html-1#target")).toBe(false);

      // Embedded media arrive as data URLs, the only local image source the section CSP admits.
      const image = target.querySelector("img")!;
      expect(image.getAttribute("src")).toBe(`data:image/png;base64,${btoa(String.fromCharCode(...PNG))}`);
    });
  });
});

describe("Word documents", () => {
  test("headings, inherited formatting, links, fields, notes and bookmarks", async () => {
    await withDom(() => {
      const styles = `<w:styles ${W}>
        <w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/></w:style>
        <w:style w:type="paragraph" w:styleId="Custom"><w:name w:val="Chapter"/><w:basedOn w:val="H1"/></w:style>
        <w:style w:type="paragraph" w:styleId="TitleStyle"><w:name w:val="Title"/></w:style>
        <w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>
        <w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault></w:docDefaults>
      </w:styles>`;
      const rels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rStyles" Type="${REL_TYPE}/styles" Target="styles.xml"/>
        <Relationship Id="rNotes" Type="${REL_TYPE}/footnotes" Target="footnotes.xml"/>
        <Relationship Id="rLink" Type="${REL_TYPE}/hyperlink" Target="https://example.com/a?b=1&amp;c=2" TargetMode="External"/>
        <Relationship Id="rBad" Type="${REL_TYPE}/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>
      </Relationships>`;
      const footnotes = `<w:footnotes ${W}>
        <w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>
        <w:footnote w:id="5"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> The note.</w:t></w:r></w:p></w:footnote>
      </w:footnotes>`;
      const core = `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Title</dc:title><dc:creator>Ada</dc:creator></cp:coreProperties>`;
      const body = [
        p("Book", '<w:pStyle w:val="TitleStyle"/><w:jc w:val="center"/>'),
        `<w:p><w:pPr><w:pStyle w:val="Custom"/></w:pPr><w:bookmarkStart w:id="0" w:name="chapter one"/><w:r><w:t>Start</w:t></w:r></w:p>`,
        `<w:p><w:r><w:rPr><w:rStyle w:val="Strong"/><w:i/></w:rPr><w:t>bold italic</w:t></w:r><w:r><w:t xml:space="preserve"> and </w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>up</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t>hidden</w:t></w:r><w:del><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>`,
        `<w:p><w:hyperlink r:id="rLink"><w:r><w:t>web</w:t></w:r></w:hyperlink><w:hyperlink r:id="rBad"><w:r><w:t>unsafe</w:t></w:r></w:hyperlink><w:hyperlink w:anchor="chapter one"><w:r><w:t>back</w:t></w:r></w:hyperlink></w:p>`,
        `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> HYPERLINK "https://field.example" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>field link</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t xml:space="preserve"> then</w:t></w:r><w:r><w:footnoteReference w:id="5"/></w:r></w:p>`,
        `<w:p><w:r><w:t>Line</w:t><w:br/><w:t>two</w:t><w:br w:type="page"/></w:r></w:p>`,
        "<w:p/>",
      ].join("");
      const result = convertDocx(
        docx(body, {
          "word/_rels/document.xml.rels": rels,
          "word/styles.xml": styles,
          "word/footnotes.xml": footnotes,
          "docProps/core.xml": core,
        }),
      );
      expect(result.title).toBe("The Title");
      expect(result.author).toBe("Ada");
      expect(result.language).toBe("zh-CN");
      expect(result.bodyHtml).toBe(
        [
          '<h1 style="text-align: center">Book</h1>',
          '<h1><a id="chapter_one"></a>Start</h1>',
          "<p><strong><em>bold italic</em></strong> and <sup>up</sup></p>",
          '<p><a href="https://example.com/a?b=1&amp;c=2">web</a>unsafe<a href="#chapter_one">back</a></p>',
          '<p><a href="https://field.example">field link</a> then<a href="#footnote-5" role="doc-noteref"><sup>1</sup></a></p>',
          "<p>Line<br>two</p>",
        ].join(""),
      );
      expect(result.notesHtml).toBe(
        '<aside id="footnote-5" role="doc-footnote"><p class="note-label">1</p><p> The note.</p></aside>',
      );
    });
  });

  test("numbered paragraphs become nested lists whose numbering continues across interruptions", async () => {
    await withDom(() => {
      const numbering = `<w:numbering ${W}>
        <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
        <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="lowerRoman"/></w:lvl></w:abstractNum>
        <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
        <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
      </w:numbering>`;
      const item = (text: string, numId: number, level = 0) =>
        p(text, `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr>`);
      const result = convertDocx(
        docx(
          [item("one", 1), item("nested", 1, 1), item("two", 1), p("aside"), item("three", 1), item("roman", 2)].join(
            "",
          ),
          {
            "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="n" Type="${REL_TYPE}/numbering" Target="numbering.xml"/></Relationships>`,
            "word/numbering.xml": numbering,
          },
        ),
      );
      expect(result.bodyHtml).toBe(
        '<ol><li>one<ul><li>nested</li></ul></li><li>two</li></ol><p>aside</p><ol start="3"><li>three</li></ol><ol type="i"><li>roman</li></ol>',
      );
    });
  });

  test("tables keep header rows and horizontal and vertical merges; images and text boxes come through", async () => {
    await withDom(() => {
      const cell = (text: string, properties = "") => `<w:tc><w:tcPr>${properties}</w:tcPr>${p(text)}</w:tc>`;
      const table = `<w:tbl>
        <w:tr><w:trPr><w:tblHeader/></w:trPr>${cell("A", '<w:gridSpan w:val="2"/>')}${cell("C")}</w:tr>
        <w:tr>${cell("tall", '<w:vMerge w:val="restart"/>')}${cell("b")}${cell("c")}</w:tr>
        <w:tr>${cell("", "<w:vMerge/>")}${cell("e")}${cell("f")}</w:tr>
      </w:tbl>`;
      const image = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="952500"/><wp:docPr id="1" name="Picture" descr="A dot"/><a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="img"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
      const box = `<w:p><w:r><w:t>Around</w:t></w:r><w:r><w:drawing><wp:anchor><wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:txbx><w:txbxContent>${p("Boxed")}</w:txbxContent></wps:txbx></wps:wsp></wp:anchor></w:drawing></w:r></w:p>`;
      const result = convertDocx(
        docx(table + image + box, {
          "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="img" Type="${REL_TYPE}/image" Target="media/dot.png"/></Relationships>`,
          "word/media/dot.png": PNG,
        }),
      );
      expect(result.bodyHtml).toBe(
        [
          "<table><tbody>",
          '<tr><th colspan="2"><p>A</p></th><th><p>C</p></th></tr>',
          '<tr><td rowspan="2"><p>tall</p></td><td><p>b</p></td><td><p>c</p></td></tr>',
          "<tr><td><p>e</p></td><td><p>f</p></td></tr>",
          "</tbody></table>",
          '<p><img src="ra-resource:0" alt="A dot" width="100"></p>',
          '<p>Around</p><div class="textbox"><p>Boxed</p></div>',
        ].join(""),
      );
      expect(result.resources).toHaveLength(1);
    });
  });
});

describe("OpenDocument text", () => {
  const ns = [
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"',
    'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"',
    'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"',
    'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"',
    'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"',
    'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"',
    'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"',
    'xmlns:xlink="http://www.w3.org/1999/xlink"',
  ].join(" ");
  const odt = (styles: string, body: string, extra: Record<string, string | Uint8Array> = {}) => {
    const files: Record<string, Uint8Array> = {
      mimetype: strToU8("application/vnd.oasis.opendocument.text"),
      "content.xml": strToU8(
        `<office:document-content ${ns}><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`,
      ),
      "meta.xml": strToU8(
        `<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><office:meta><dc:title>Notes</dc:title><dc:creator>Grace</dc:creator><dc:language>fr-FR</dc:language></office:meta></office:document-meta>`,
      ),
    };
    for (const [name, value] of Object.entries(extra)) files[name] = typeof value === "string" ? strToU8(value) : value;
    return zipSync(files);
  };

  test("headings, character styles, spaces, links, notes, lists, tables and images", async () => {
    await withDom(() => {
      const styles = `
        <style:style style:name="T1" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>
        <style:style style:name="T2" style:family="text"><style:text-properties style:text-position="super 58%"/></style:style>
        <style:style style:name="P1" style:family="paragraph"><style:paragraph-properties fo:text-align="center"/></style:style>
        <text:list-style style:name="L1"><text:list-level-style-number text:level="1" style:num-format="1"/><text:list-level-style-bullet text:level="2"/></text:list-style>`;
      const body = `
        <text:h text:outline-level="2"><text:bookmark-start text:name="sec"/>Section</text:h>
        <text:p text:style-name="P1">Plain <text:span text:style-name="T1">bold</text:span>  x<text:s text:c="2"/>y<text:span text:style-name="T2">2</text:span><text:a xlink:href="#sec">back</text:a><text:note text:note-class="footnote"><text:note-citation>9</text:note-citation><text:note-body><text:p>Note body</text:p></text:note-body></text:note></text:p>
        <text:list text:style-name="L1"><text:list-item><text:p>one</text:p><text:list><text:list-item><text:p>inner</text:p></text:list-item></text:list></text:list-item><text:list-item><text:p>two</text:p></text:list-item></text:list>
        <table:table><table:table-header-rows><table:table-row><table:table-cell table:number-columns-spanned="2"><text:p>H</text:p></table:table-cell><table:covered-table-cell/></table:table-row></table:table-header-rows><table:table-row><table:table-cell><text:p>a</text:p></table:table-cell><table:table-cell><text:p>b</text:p></table:table-cell></table:table-row></table:table>
        <text:p><draw:frame svg:width="1in"><draw:image xlink:href="Pictures/dot.png"/><svg:title>Dot</svg:title></draw:frame></text:p>
        <text:p/>`;
      const result = convertOdt(odt(styles, body, { "Pictures/dot.png": PNG }));
      expect(result.title).toBe("Notes");
      expect(result.author).toBe("Grace");
      expect(result.language).toBe("fr-FR");
      expect(result.bodyHtml).toBe(
        [
          '<h2><a id="sec"></a>Section</h2>',
          '<p style="text-align: center">Plain <strong>bold</strong> x  y<sup>2</sup><a href="#sec">back</a><a href="#footnote-1" role="doc-noteref"><sup>1</sup></a></p>',
          "<ol><li><p>one</p><ul><li><p>inner</p></li></ul></li><li><p>two</p></li></ol>",
          '<table><tbody><tr><th colspan="2"><p>H</p></th></tr><tr><td><p>a</p></td><td><p>b</p></td></tr></tbody></table>',
          '<p><img src="ra-resource:0" alt="Dot" width="96"></p>',
        ].join(""),
      );
      expect(result.notesHtml).toBe(
        '<aside id="footnote-1" role="doc-footnote"><p class="note-label">1</p><p>Note body</p></aside>',
      );
    });
  });
});

describe("documents that are not as their format has them", () => {
  test("Word: what wraps text, moves it, or draws it does not hide it", async () => {
    await withDom(() => {
      const mc = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
      const m = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
      const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
      const body = [
        `<w:p><w:moveFrom>${run("gone")}</w:moveFrom><w:moveTo>${run("moved ")}</w:moveTo><w:del><w:r><w:delText>cut</w:delText></w:r></w:del><w:odd>${run("odd")}</w:odd></w:p>`,
        // A field that begins and never ends.
        `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r>${run("shown")}</w:p>`,
        `<w:p><w:r><w:ruby><w:rt>${run("kan")}</w:rt><w:rubyBase>${run("漢")}</w:rubyBase></w:ruby></w:r></w:p>`,
        `<w:p><m:oMath ${m}><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup><m:r><m:t>=</m:t></m:r><m:f><m:num><m:r><m:t>a+b</m:t></m:r></m:num><m:den><m:r><m:t>c</m:t></m:r></m:den></m:f></m:oMath></w:p>`,
        `<w:p><w:r><mc:AlternateContent ${mc}><mc:Fallback><w:t>fallback</w:t></mc:Fallback></mc:AlternateContent></w:r></w:p>`,
        `<w:tbl><w:sdt><w:sdtContent><w:tr><w:ins><w:tc>${p("cell")}</w:tc></w:ins></w:tr></w:sdtContent></w:sdt></w:tbl>`,
        run("loose"),
      ].join("");
      expect(convertDocx(docx(body)).bodyHtml).toBe(
        [
          "<p>moved odd</p>",
          "<p>shown</p>",
          "<p><ruby>漢<rt>kan</rt></ruby></p>",
          "<p>x<sup>2</sup>=(a+b)/c</p>",
          "<p>fallback</p>",
          "<table><tbody><tr><td><p>cell</p></td></tr></tbody></table>",
          "<p>loose</p>",
        ].join(""),
      );
    });
  });

  test("Word: a formula in a formula in a formula takes time by its length", async () => {
    await withDom(() => {
      const m = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
      const nested = "<m:rad><m:deg>".repeat(200) + "<m:r><m:t>x</m:t></m:r>" + "</m:deg></m:rad>".repeat(200);
      const { bodyHtml } = convertDocx(docx(`<w:p><m:oMath ${m}>${nested}</m:oMath></w:p>`));
      expect(bodyHtml.replace(/<[^>]*>/g, "")).toMatch(/^x√+$/);
    });
  });

  test("OpenDocument: one XML file with its pictures in it, and words in drawings", async () => {
    await withDom(async () => {
      const ns =
        'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/"';
      const result = convertOdt(
        strToU8(
          `<?xml version="1.0"?><office:document ${ns}><office:meta><dc:title>Flat</dc:title></office:meta><office:body><office:text>` +
            `<text:tracked-changes><text:p>cut</text:p></text:tracked-changes><text:p>One<draw:rect><text:p>drawn</text:p></draw:rect></text:p>` +
            `<draw:frame><draw:text-box><text:p>boxed</text:p></draw:text-box></draw:frame>` +
            `<text:p><draw:frame><draw:image><office:binary-data>${btoa(String.fromCharCode(...PNG))}</office:binary-data></draw:image></draw:frame></text:p>` +
            `</office:text></office:body></office:document>`,
        ),
      );
      expect(result.title).toBe("Flat");
      expect(result.bodyHtml).toBe(
        '<p>One<span class="textbox">drawn</span></p><div class="textbox"><p>boxed</p></div><p><img src="ra-resource:0" alt=""></p>',
      );
      expect(await result.resources![0]!.read()).toEqual(PNG);
    });
  });

  test("a page's loose words stay in their chapters", async () => {
    await withDom(async () => {
      const book = buildHtmlFoliateBook(
        strToU8("<title/><body>before<h1>One</h1>bare <b>bold</b> after<p>x</p><h1>Two</h1><p>y</p></body>end"),
        "page.html",
      );
      const texts = await Promise.all(
        book.sections.map(async (section) => (await section.createDocument!()).body.textContent!.trim()),
      );
      expect(texts).toEqual(["before", "Onebare bold afterx", "Twoyend"]);
    });
  });
});

describe("Rich Text Format", () => {
  const rtf = (text: string) => new Uint8Array(Array.from(text, (char) => char.charCodeAt(0)));

  test("code pages follow the font's character set; Unicode escapes skip their fallback", async () => {
    await withDom(() => {
      // 你好 in GBK under a CP1252 document whose default font is Chinese, then 世 as \u with a
      // two-byte fallback.
      const result = convertRtf(
        rtf(
          "{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl\\f0\\fnil\\fcharset134 SimSun;\\f1\\fswiss Arial;}" +
            "{\\info{\\title \\'c4\\'e3\\'ba\\'c3}{\\author Lu}}" +
            "\\f0 \\'c4\\'e3\\'ba\\'c3\\par\\f1\\uc2\\u19990\\'3f\\'3f!\\par}",
        ),
      );
      expect(result.title).toBe("你好");
      expect(result.author).toBe("Lu");
      expect(result.bodyHtml).toBe("<p>你好</p><p>世!</p>");
    });
  });

  test("a double-byte character whose trail byte is a printable or escaped ASCII character", async () => {
    await withDom(() => {
      // GBK 癨 = B0 5C: its trail byte is a backslash, written escaped. 誤 in Big5 = BB 7E.
      const result = convertRtf(
        rtf("{\\rtf1\\ansicpg936 \\'b0\\\\\\par{\\fonttbl\\f1\\fcharset136 MingLiU;}\\f1 \\'bb~\\par}"),
      );
      expect(result.bodyHtml).toBe("<p>癨</p><p>誤</p>");
    });
  });

  test("headings from the style sheet, formatting, links, notes, tables with merges and pictures", async () => {
    await withDom(() => {
      const source =
        "{\\rtf1\\ansi{\\stylesheet{\\s0 Normal;}{\\s1\\sbasedon0 heading 1;}{\\*\\cs10 Default Paragraph Font;}}" +
        "{\\header {\\pard Page header\\par}}" +
        "\\pard\\s1 Chapter\\par" +
        '\\pard\\qc Centered {\\b bold}{\\i\\ul it}\\i0 {\\super 2} \\emdash {\\field{\\*\\fldinst HYPERLINK "https://example.com"}{\\fldrslt link}}' +
        "{\\super\\chftn}{\\footnote\\pard {\\super\\chftn} Foot\\par}{\\footnote\\ftnalt\\pard End\\par}\\par" +
        "\\trowd\\clvmgf\\cellx1000\\clmgf\\cellx2000\\clmrg\\cellx3000\\pard\\intbl tall\\cell wide\\cell \\cell\\row" +
        "\\trowd\\clvmrg\\cellx1000\\cellx2000\\cellx3000\\pard\\intbl \\cell x\\cell y\\cell\\row" +
        "\\pard After\\par" +
        "{\\*\\shppict{\\pict\\pngblip\\picwgoal1500 89504e470d0a1a0a01020304}}{\\nonshppict{\\pict\\wmetafile8 0102}}\\par}";
      const result = convertRtf(rtf(source));
      expect(result.bodyHtml).toBe(
        [
          "<h1>Chapter</h1>",
          '<p style="text-align: center">Centered <strong>bold</strong><em><u>it</u></em><sup>2</sup> —<a href="https://example.com">link</a><a href="#footnote-1" role="doc-noteref"><sup>1</sup></a><a href="#endnote-1" role="doc-noteref"><sup>*1</sup></a></p>',
          '<table><tbody><tr><td rowspan="2"><p>tall</p></td><td colspan="2"><p>wide</p></td></tr><tr><td><p>x</p></td><td><p>y</p></td></tr></tbody></table>',
          "<p>After</p>",
          '<p><img src="ra-resource:0" alt="" width="100"></p>',
        ].join(""),
      );
      expect(result.notesHtml).toBe(
        '<aside id="footnote-1" role="doc-footnote"><p class="note-label">1</p><p> Foot</p></aside>' +
          '<aside id="endnote-1" role="doc-endnote"><p class="note-label">*1</p><p>End</p></aside>',
      );
      expect(result.resources).toHaveLength(1);
    });
  });

  test("shapes show their words and pictures, once, after the paragraph they are anchored in", async () => {
    await withDom(() => {
      const picture = "{\\pict\\pngblip 89504e470d0a1a0a01020304}";
      const source =
        "{\\rtf1 Before{\\shp{\\*\\shpinst\\shpleft100{\\sp{\\sn shapeType}{\\sv 202}}{\\shptxt \\pard in a box\\par}}{\\shprslt{\\*\\do{\\dptxbxtext\\pard in a box\\par}}}} after\\par" +
        `{\\shp{\\*\\shpinst{\\sp{\\sn fillBlip}{\\sv ${picture}}}{\\sp{\\sn pib}{\\sv ${picture}}}}}\\par}`;
      const result = convertRtf(rtf(source));
      expect(result.bodyHtml).toBe(
        '<p>Before after</p><div class="textbox"><p>in a box</p></div><p><img src="ra-resource:0" alt=""></p>',
      );
    });
  });

  test("a group that never ends and a length that lies do not hide the text", async () => {
    await withDom(() => {
      expect(convertRtf(rtf("{\\rtf1{\\*\\generator Writer;\\par\\pard One\\par\\pard Two\\par}")).bodyHtml).toBe(
        "<p>One</p><p>Two</p>",
      );
      expect(convertRtf(rtf("{\\rtf1 One{\\pict\\pngblip\\bin99999 abc} two\\par Three\\par}")).bodyHtml).toBe(
        "<p>One two</p><p>Three</p>",
      );
      // A header may have paragraphs, whatever is not closed elsewhere.
      expect(convertRtf(rtf("{\\rtf1{\\header\\pard Head\\par}{\\b One\\par\\pard Two\\par}")).bodyHtml).toBe(
        "<p><strong>One</strong></p><p><strong>Two</strong></p>",
      );
    });
  });

  test("rejects a file that is not RTF", async () => {
    await withDom(() => {
      expect(() => convertRtf(rtf("plain text"))).toThrow();
    });
  });
});

describe("Markdown", () => {
  test("front matter supplies the metadata and is not rendered", async () => {
    await withDom(() => {
      const result = convertMarkdown(
        strToU8(
          '---\ntitle: "Field Notes"\nauthor:\n  - Mary\n  - Anne\nlang: en-GB\n---\n# One\n\n| a | b |\n|---|---|\n| 1 | 2 |\n',
        ),
      );
      expect(result.title).toBe("Field Notes");
      expect(result.author).toBe("Mary");
      expect(result.language).toBe("en-GB");
      expect(result.bodyHtml).toContain("<h1>One</h1>");
      expect(result.bodyHtml).toContain("<table>");
      expect(result.bodyHtml).not.toContain("Field Notes");
    });
  });

  test("GitHub-style footnotes become notes, numbered by first reference", async () => {
    await withDom(() => {
      const result = convertMarkdown(
        strToU8(
          "Second[^b] first[^a] again[^b] missing[^x].\n\n[^a]: Note *a*.\n[^b]: Note b,\n    continued.\n\n`[^a]` in code.\n",
        ),
      );
      expect(result.bodyHtml).toBe(
        '<p>Second<a href="#footnote-b" role="doc-noteref"><sup>1</sup></a> first<a href="#footnote-a" role="doc-noteref"><sup>2</sup></a> again<a href="#footnote-b" role="doc-noteref"><sup>1</sup></a> missing[^x].</p>\n<p><code>[^a]</code> in code.</p>\n',
      );
      expect(result.notesHtml).toBe(
        '<aside id="footnote-b" role="doc-footnote"><p class="note-label">1</p><p>Note b,\ncontinued.</p>\n</aside>' +
          '<aside id="footnote-a" role="doc-footnote"><p class="note-label">2</p><p>Note <em>a</em>.</p>\n</aside>',
      );
    });
  });

  test("a file without front matter is all body", () => {
    expect(splitFrontMatter("# Title\n---\ntext")).toEqual({ matter: {}, body: "# Title\n---\ntext" });
    expect(splitFrontMatter("---\nauthors: [Ann, Bob]\n---\nbody").matter).toEqual({
      title: undefined,
      author: "Ann",
      language: undefined,
    });
  });
});
