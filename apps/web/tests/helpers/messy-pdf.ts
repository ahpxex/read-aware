/** PDFs as they come: written by scanners, printers and programs of thirty years, and cut and joined since. */
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFString,
  rgb,
  StandardFonts,
} from "pdf-lib";
import { strToU8 } from "fflate";
import { joinBytes } from "../fixtures/foliate-mobi";
import { cutShort, messyFormat, type MessyFile } from "./messy-format";
import { chaptersOf, markOf, type PlainText } from "./messy-text";

const LINE = 60;
/** A letter for every byte: the decoder called latin1 is that of Windows, and some of its letters are not. */
const lettersOf = (bytes: Uint8Array) => Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
const bytesOf = (text: string) => Uint8Array.from(text, (letter) => letter.charCodeAt(0));

/** The file as text, changed, and as bytes again. */
const rewrite = (bytes: Uint8Array, change: (text: string) => string) => bytesOf(change(lettersOf(bytes)));

export const PDF = messyFormat({
  drawn: true,
  faults: {
    junkBefore: "something stands before its %PDF",
    junkAfter: "something stands after its end",
    noEnd: "its last lines are missing",
    wrongOffsets: "its table of objects points beside them",
    brokenOutline: "its outline points at things that are no outline",
    endlessOutline: "its outline goes round in a circle",
    brokenMetadata: "its metadata is no XML, and its title no text",
    brokenLabels: "its page numbers are nonsense",
    tooManyPages: "it says it has more pages than there are",
    lostPage: "one of its pages is not in the file",
    emptyPageBox: "a page is nothing wide and nothing high",
    noPageBox: "a page does not say how large it is",
    flippedPageBox: "a page's corners are the wrong way round",
    vastPageBox: "a page is as large as a wall",
    tinyPageBox: "a page is one point wide",
    brokenContent: "what a page draws is garbage",
    brokenFlate: "what a page draws does not unpack",
    lostFont: "the font of a page is missing",
    brokenFont: "the font of a page is garbage",
    lostPicture: "the picture of a page is missing",
    brokenPicture: "the picture of a page is garbage",
    brokenAnnotations: "the links of a page are garbage",
    turnedPage: "a page is turned by a quarter, another by a number that is none",
    cutShort: "the file is cut short",
    nothing: "nothing in it is a PDF but its first line",
  },
  async make(text: PlainText, has): Promise<MessyFile> {
    const name = "Messy Document.pdf";
    if (has("nothing")) return { name, bytes: strToU8("%PDF-1.7\nnothing at all\n"), words: [], hopeless: true };
    const pdf = await PDFDocument.create();
    pdf.setTitle(text.title ?? "A Messy Document");
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const chapters = chaptersOf({ ...text, script: "latin" });
    const words = new Set<string>();
    const pages = chapters.map((paragraphs, chapter) => {
      const page = pdf.addPage([400, 560]);
      let y = 530;
      for (const [at, paragraph] of paragraphs.entries()) {
        if (y < 60) break;
        page.drawText(paragraph.slice(0, LINE), { x: 20, y, size: 10, font });
        words.add(markOf(chapter, at));
        y -= 24;
      }
      page.drawRectangle({ x: 20, y: 20, width: 40, height: 20, color: rgb(0.3, 0.4, 0.5) });
      return page;
    });
    const { context, catalog } = pdf;
    /** The page most faults are about, in the middle where the book goes on after it. */
    const at = Math.min(1, pages.length - 1);
    const page = pages[at]!.node;
    const dropWords = () => {
      for (const word of words) if (word.startsWith(`c${at}p`)) words.delete(word);
    };
    const garbage = (extra = {}) =>
      context.register(
        PDFRawStream.of(context.obj(extra) as PDFDict, strToU8("q 1 0 0 BT ((( garbage >> Tf 7 7 7 cm")),
      );

    if (has("brokenOutline"))
      catalog.set(
        PDFName.of("Outlines"),
        context.register(context.obj({ First: context.register(context.obj([1, 2, 3])), Last: 7, Count: "many" })),
      );
    if (has("endlessOutline")) {
      const outline = context.nextRef();
      const item = context.nextRef();
      context.assign(
        item,
        context.obj({ Title: PDFString.of("Again"), Parent: outline, Next: item, First: item, Dest: [3, "Fit"] }),
      );
      context.assign(outline, context.obj({ Type: "Outlines", First: item, Last: item, Count: 1 }));
      catalog.set(PDFName.of("Outlines"), outline);
    }
    if (has("brokenMetadata")) {
      catalog.set(PDFName.of("Metadata"), garbage({ Type: "Metadata", Subtype: "XML" }));
      context.trailerInfo.Info = context.register(context.obj({ Title: [1, 2], Author: 4, CreationDate: "yesterday" }));
    }
    if (has("brokenLabels")) catalog.set(PDFName.of("PageLabels"), context.obj({ Nums: ["a", 7, 0] }));
    if (has("emptyPageBox")) page.set(PDFName.of("MediaBox"), context.obj([0, 0, 0, 0]));
    if (has("noPageBox")) page.delete(PDFName.of("MediaBox"));
    if (has("flippedPageBox")) page.set(PDFName.of("MediaBox"), context.obj([400, 560, 0, 0]));
    if (has("vastPageBox")) page.set(PDFName.of("MediaBox"), context.obj([0, 0, 40_000, 56_000]));
    if (has("tinyPageBox")) {
      page.set(PDFName.of("MediaBox"), context.obj([0, 0, 1, 560]));
      dropWords();
    }
    if (has("turnedPage")) {
      page.set(PDFName.of("Rotate"), PDFNumber.of(90));
      pages.at(-1)!.node.set(PDFName.of("Rotate"), PDFNumber.of(37));
    }
    if (has("brokenContent")) page.set(PDFName.of("Contents"), garbage());
    if (has("brokenFlate")) page.set(PDFName.of("Contents"), garbage({ Filter: "FlateDecode" }));
    if (has("brokenContent") || has("brokenFlate")) dropWords();
    const resources = page.Resources()!;
    if (has("lostFont") || has("brokenFont")) {
      const fonts = resources.lookup(PDFName.of("Font"), PDFDict);
      for (const key of fonts.keys())
        fonts.set(
          key,
          has("lostFont")
            ? PDFRef.of(9999)
            : context.obj({
                Type: "Font",
                Subtype: "TrueType",
                BaseFont: "Gone",
                FontDescriptor: { FontFile2: garbage() },
              }),
        );
    }
    if (has("lostPicture") || has("brokenPicture")) {
      const picture = has("lostPicture")
        ? PDFRef.of(9998)
        : garbage({
            Type: "XObject",
            Subtype: "Image",
            Width: 300,
            Height: 400,
            ColorSpace: "DeviceRGB",
            BitsPerComponent: 8,
            Filter: "DCTDecode",
          });
      resources.set(PDFName.of("XObject"), context.obj({ Scan: picture }));
      const draw = context.register(
        PDFRawStream.of(context.obj({}) as PDFDict, strToU8("q 100 0 0 100 20 40 cm /Scan Do Q\n")),
      );
      const contents = page.lookup(PDFName.of("Contents"));
      page.set(
        PDFName.of("Contents"),
        context.obj([
          ...(contents instanceof PDFArray ? contents.asArray() : [page.get(PDFName.of("Contents"))!]),
          draw,
        ]),
      );
    }
    if (has("brokenAnnotations"))
      page.set(PDFName.of("Annots"), context.obj([PDFRef.of(9997), 4, { Type: "Annot", Subtype: "Link", Rect: [1] }]));

    let bytes: Uint8Array = await pdf.save({ useObjectStreams: false });
    if (has("tooManyPages"))
      bytes = rewrite(bytes, (file) => file.replace(`/Count ${pages.length}`, `/Count ${pages.length + 5}`));
    if (has("lostPage")) {
      const { ref } = pages[at]!;
      bytes = rewrite(bytes, (file) =>
        file.replace(`\n${ref.objectNumber} 0 obj`, `\n${ref.objectNumber + 7000} 0 obj`),
      );
      dropWords();
    }
    if (has("wrongOffsets"))
      bytes = rewrite(bytes, (file) => file.replace(/^(\d{10}) 00000 n/gm, "0000000017 00000 n"));
    if (has("noEnd")) bytes = rewrite(bytes, (file) => file.slice(0, file.lastIndexOf("startxref")));
    if (has("junkBefore"))
      bytes = joinBytes(strToU8("HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\n\r\n"), bytes);
    if (has("junkAfter")) bytes = joinBytes(bytes, strToU8(`\n<html>${"<!-- x -->".repeat(300)}</html>`));
    if (has("cutShort")) {
      // The pages before the cut may be there, and the list of them may not.
      return { name, bytes: cutShort(bytes, 0.6), words: [], hopeless: "maybe" };
    }
    return { name, bytes, words: [...words] };
  },
});
