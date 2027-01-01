import type { Book } from "@foliate/book";
import { makeEPUBFixture } from "../fixtures/foliate-epub";
import { anchorRangeOf, rendererOf } from "./runtime-assertions";

type Modules = {
  epub: typeof import("@foliate/epub");
  view: typeof import("@foliate/view");
  epubDocument: typeof import("@foliate/epub-document");
  xmlDocument: typeof import("@foliate/xml-document");
};
type Result = { name: string; passed: boolean; details?: string };

export async function runEPUBRegressions(modules: Modules): Promise<Result[]> {
  if (!("__TAURI_INTERNALS__" in window)) throw new Error("Run inside Tauri");
  const results: Result[] = [];
  const check = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
      results.push({ name, passed: true });
    } catch (error) {
      results.push({ name, passed: false, details: String(error) });
    }
  };
  const equal = (actual: unknown, expected: unknown) => {
    if (actual !== expected) throw new Error(`Expected ${String(expected)}, received ${String(actual)}`);
  };
  const mount = () => {
    const view = new modules.view.View();
    view.style.cssText =
      "display:block;position:fixed;left:0;top:0;width:900px;height:600px;opacity:0;pointer-events:none;z-index:-1";
    document.body.append(view);
    return view;
  };
  await check("EPUB native CSS, SVG, grouped TOC, notes and element CFI selections", async () => {
    const book = await new modules.epub.EPUB(makeEPUBFixture().archive).init();
    const view = mount();
    try {
      await view.open(book);
      await view.goTo(0);
      const doc: Document | undefined = rendererOf(view).getContents()[0]?.doc;
      if (!doc) throw new Error("Missing EPUB content document");
      equal(doc.defaultView?.getComputedStyle(doc.body).color, "rgb(12, 34, 56)");
      const image = doc.querySelector("img");
      if (!image) throw new Error("Missing EPUB image");
      await image.decode();
      equal(image.naturalWidth, 32);
      const range = doc.createRange();
      range.selectNodeContents(doc.querySelector("em")!);
      const target = view.resolveCFI(view.getCFI(0, range));
      equal(anchorRangeOf(target, doc).toString(), "EPUB");
      await view.goTo("OPS/two.xhtml#note");
      equal(rendererOf(view).getContents()[0]?.index, 1);
      equal(rendererOf(view).getContents()[0]?.doc.querySelector("aside")?.textContent, "Footnote text.");
    } finally {
      await view.close();
      view.remove();
      book.destroy();
    }
  });

  const { parseContentDocument } = modules.epubDocument;
  const { parseXML } = modules.xmlDocument;
  const XHTML = "application/xhtml+xml";
  const html = (head: string, body: string) =>
    `<html xmlns="http://www.w3.org/1999/xhtml"><head>${head}</head>${body}</html>`;
  await check("EPUB chapters keep their text, whatever their files are like", async () => {
    const files: [string, string, string][] = [
      ["strict", html("<title>T</title>", "<body><p>Said &amp; done</p></body>"), XHTML],
      [
        "an entity without a DTD",
        html("<title>T</title>", "<body><p>Said&nbsp;&amp;&nbsp;done</p></body>"),
        "text/html",
      ],
      ["a bare ampersand", html("<title>T</title>", "<body><p>Said & done</p></body>"), "text/html"],
      ["a tag left open", html("<title>T</title>", "<body><p>Said &amp; done</body>"), "text/html"],
      ["a title that closes itself", html("<title/>", "<body><p>Said &amp; done<br></p></body>"), "text/html"],
      ["a script that closes itself", html(`<script src="a>b.js"/>`, "<body><p>Said & done</p></body>"), "text/html"],
      ["no body", html("<title>T</title>", "<p>Said &amp; done</p>"), XHTML],
      ["no namespace", "<html><head/><body><p>Said &amp; done</p></body></html>", "text/html"],
    ];
    for (const [name, text, as] of files) {
      const { doc, type } = parseContentDocument(text, XHTML, name);
      const read = doc.body.textContent!.replace(/\s/g, " ").trim();
      if (read !== "Said & done" || type !== as) throw new Error(`${name}: “${read}” as ${type}`);
    }
  });
  await check("EPUB packages are mended where a mistake has one meaning, and refused where it has none", async () => {
    const title = (text: string) =>
      parseXML(text, "package.opf").getElementsByTagNameNS("http://purl.org/dc/elements/1.1/", "title")[0]?.textContent;
    const ns = 'xmlns:dc="http://purl.org/dc/elements/1.1/"';
    equal(title(`\n <?xml version="1.0"?><package ${ns}><dc:title>A</dc:title></package>`), "A");
    equal(
      title(`<package ${ns}><dc:title>Salt & Light &eacute; &nobody; &#38;</dc:title></package>`),
      "Salt & Light é &nobody; &",
    );
    equal(title("<package><dc:title>No\u0001 prefix</dc:title></package>"), "No prefix");
    equal(title(`<package ${ns}><metadata><dc:title>Left <b>open</dc:title></package>`), "Left open");
    equal(title(`<package ${ns}><metadata><dc:title>Cut sho`), "Cut sho");
    let refused = "";
    try {
      parseXML("no package at all", "package.opf");
    } catch (error) {
      refused = String(error);
    }
    if (!refused.includes("package.opf")) throw new Error(`Read a package that is none: ${refused}`);
  });

  for (const name of ["santi", "karamazov", "lebon", "refactoring", "berger"]) {
    await check(`EPUB existing fixture ${name}: ZIP, first chapter, resources and CFI`, async () => {
      const response = await fetch(new URL(`../../../../packages/agent/fixtures/${name}.epub`, import.meta.url));
      if (!response.ok) throw new Error(`Fixture read failed: ${response.status}`);
      const book: Book = await modules.view.makeBook(new File([await response.blob()], `${name}.epub`));
      const view = mount();
      try {
        if (!book.sections.length) throw new Error("Book has no sections");
        await view.open(book);
        const index = book.sections.findIndex((section) => section.linear !== "no");
        await view.goTo(index);
        const content: { doc: Document; index: number } | undefined = rendererOf(view).getContents()[0];
        if (!content) throw new Error("First chapter did not load");
        equal(content.index, index);
        for (const img of content.doc.querySelectorAll("img")) {
          // Some repository books have missing illustrations in their ZIP.
          // The deterministic fixture above requires a successfully decoded SVG.
          if (img.getAttribute("src")) await img.decode();
        }
        const walker = content.doc.createTreeWalker(content.doc.body, NodeFilter.SHOW_TEXT, {
          acceptNode: (node) =>
            node.textContent?.trim() && !node.parentElement?.closest("script,style")
              ? NodeFilter.FILTER_ACCEPT
              : NodeFilter.FILTER_REJECT,
        });
        const text = walker.nextNode();
        if (text) {
          const range = content.doc.createRange();
          range.selectNodeContents(text);
          equal(anchorRangeOf(view.resolveCFI(view.getCFI(index, range)), content.doc).toString(), range.toString());
        }
      } finally {
        await view.close();
        view.remove();
        await book.destroy?.();
      }
    });
  }
  return results;
}
