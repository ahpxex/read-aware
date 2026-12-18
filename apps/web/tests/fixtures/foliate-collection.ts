import type { Archive } from "../../foliate-js/src/epub-resources.js";

/**
 * An EPUB shaped like a collected works — one file per section and one
 * navigation entry per section, in reading order — as an in-memory archive the
 * engine's EPUB loader opens.
 *
 * Shared by the chapter-map cost test and the `toc-cost` harness so both
 * measure the same book shape: the real collection behind this work is 6 696
 * sections and 6 743 entries, which is the ratio that turns every per-entry
 * section scan into seconds.
 */
export function collectionArchive(count: number): Archive {
  const texts = new Map<string, string>();
  const hrefs = Array.from({ length: count }, (_, index) => `text/${String(index).padStart(4, "0")}.xhtml`);
  const manifest = hrefs
    .map((href, index) => `<item id="s${index}" href="${href}" media-type="application/xhtml+xml"/>`)
    .join("\n        ");
  const spine = hrefs.map((_, index) => `<itemref idref="s${index}"/>`).join("");
  const links = hrefs.map((href, index) => `<li><a href="${href}">第${index}章</a></li>`).join("");
  texts.set(
    "META-INF/container.xml",
    '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>' +
      '<rootfile full-path="OPS/package.opf" media-type="application/oebps-package+xml"/>' +
      "</rootfiles></container>",
  );
  texts.set(
    "OPS/package.opf",
    `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"
        unique-identifier="uid" version="3.0">
      <metadata>
        <dc:identifier id="uid">collection</dc:identifier>
        <dc:title>Collection</dc:title>
        <dc:language>zh</dc:language>
      </metadata>
      <manifest>
        <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
        ${manifest}
      </manifest>
      <spine>${spine}</spine>
    </package>`,
  );
  texts.set(
    "OPS/nav.xhtml",
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">' +
      `<body><nav epub:type="toc"><ol>${links}</ol></nav></body></html>`,
  );
  for (const [index, href] of hrefs.entries())
    texts.set(
      `OPS/${href}`,
      `<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>第${index}章</h1><p>正文</p></body></html>`,
    );
  return {
    loadText: (path: string) => texts.get(path) ?? null,
    loadBlob: () => null,
    getSize: (path: string) => texts.get(path)?.length,
  };
}
