/**
 * Rich Text Format (.rtf) documents as a converted HTML body.
 *
 * A single pass over the control-word stream with a stack of group states.
 * Text arrives three ways — literal bytes, `\'hh` escapes and `\uN` code
 * points — and the bytes are decoded with the code page of the current font's
 * character set (falling back to the document's `\ansicpgN`), so GBK, Big5,
 * Shift_JIS and the Windows single-byte pages read correctly. A run of bytes is
 * decoded as a whole: a double-byte character's trail byte may be a printable
 * ASCII character or an escaped `\\`.
 *
 * Paragraphs, headings (from `\outlinelevel` or a `heading N` style), tables
 * (with merged cells), footnotes and endnotes, hyperlink fields, bookmarks and
 * PNG/JPEG pictures become HTML; page furniture (headers, footers, sections)
 * and drawing objects are left out.
 */
import { inferBookLanguage } from "./book-language";
import {
  noteHtml,
  noteReferenceHtml,
  resourceSrc,
  type ConvertedDocument,
  type DocumentResource,
} from "./document-book";
import {
  anchorId,
  DOCUMENT_STYLE,
  hasVisibleContent,
  paragraphHtml,
  renderInline,
  safeHref,
  type Alignment,
  type InlineFormat,
  type InlineSegment,
} from "./document-markup";
import { escapeHtml } from "./section-document";

/** Destinations whose content is never reading text. */
const SKIPPED_DESTINATIONS = new Set([
  "colortbl",
  "header",
  "headerl",
  "headerr",
  "headerf",
  "footer",
  "footerl",
  "footerr",
  "footerf",
  "ftnsep",
  "ftnsepc",
  "ftncn",
  "aftnsep",
  "aftnsepc",
  "aftncn",
  "xe",
  "tc",
  "tcn",
  "txe",
  "rxe",
  "objdata",
  "objclass",
  "objname",
  "nonshppict",
  "shp",
  "shpinst",
  "shptxt",
  "do",
  "pn",
  "annotation",
  "atnid",
  "atnauthor",
  "atndate",
  "atnref",
  "atrfstart",
  "atrfend",
  "bkmkend",
  "comment",
  "docvar",
  "userprops",
  "revtbl",
  "rsidtbl",
  "filetbl",
  "listtable",
  "listoverridetable",
  "pgdsctbl",
  "generator",
  "themedata",
  "colorschememapping",
  "datastore",
  "latentstyles",
  "xmlnstbl",
  "mmathPr",
  "fchars",
  "lchars",
  "wgrffmtfilter",
  "operator",
  "picprop",
  "blipuid",
  "expandedcolortbl",
]);

/** Single-character control words. */
const SYMBOLS: Record<string, string> = {
  emdash: "—",
  endash: "–",
  bullet: "•",
  lquote: "‘",
  rquote: "’",
  ldblquote: "“",
  rdblquote: "”",
  emspace: " ",
  enspace: " ",
  qmspace: " ",
  zwj: "‍",
  zwnj: "‌",
  zwbo: "​",
  ltrmark: "‎",
  rtlmark: "‏",
};

/** `\fcharsetN` → the code page its bytes are in. */
const CHARSET_CODE_PAGES: Record<number, string> = {
  77: "macintosh",
  128: "shift_jis",
  129: "euc-kr",
  130: "euc-kr",
  134: "gbk",
  136: "big5",
  161: "windows-1253",
  162: "windows-1254",
  163: "windows-1258",
  177: "windows-1255",
  178: "windows-1256",
  186: "windows-1257",
  204: "windows-1251",
  222: "windows-874",
  238: "windows-1250",
};

/** `\ansicpgN` / `\cpgN` → a TextDecoder label. */
function codePageLabel(page: number): string {
  switch (page) {
    case 932:
      return "shift_jis";
    case 936:
      return "gbk";
    case 949:
      return "euc-kr";
    case 950:
      return "big5";
    case 10000:
      return "macintosh";
    case 20936:
      return "gb2312";
    case 54936:
      return "gb18030";
    case 65001:
      return "utf-8";
    default:
      return page >= 874 && page <= 1258 ? `windows-${page}` : "windows-1252";
  }
}

type Destination =
  | "body"
  | "skip"
  | "fonttbl"
  | "stylesheet"
  | "info"
  | "title"
  | "author"
  | "pict"
  | "fldinst"
  | "bkmkstart";

type Field = { instruction: string };

type State = {
  destination: Destination;
  /** `\ucN`: how many fallback characters follow each `\uN`. */
  unicodeSkip: number;
  font: number | null;
  format: InlineFormat;
  hidden: boolean;
  field: Field | null;
  /** The paragraph properties in force; RTF scopes them to groups like character formatting. */
  paragraph: ParagraphProperties;
  /** Inside `\listtext`/`\pntext`: the rendered list marker, often a symbol-font glyph. */
  listMarker: boolean;
  /** The note this text belongs to, shared by every group inside it. */
  note: { endnote: boolean } | null;
  /** Set on the group that opened a destination this converter acts on when it closes. */
  closes?: () => void;
};

type ParagraphProperties = { alignment: Alignment; style: number; outlineLevel: number | null; inTable: boolean };

const defaultParagraph = (): ParagraphProperties => ({ alignment: null, style: 0, outlineLevel: null, inTable: false });

type CellDefinition = { mergeFirst: boolean; mergeContinue: boolean; vertical: "first" | "continue" | null };

/** One flow of paragraphs: the body, or a note's text. */
class Flow {
  blocks: string[] = [];
  segments: InlineSegment[] = [];
  /** Finished rows of the table in progress, with the cell definitions in force at their `\row`. */
  rows: Array<{ cells: string[]; header: boolean; definitions: CellDefinition[] }> = [];
  /** Cells of the row in progress, and paragraphs of the cell in progress. */
  row: string[] | null = null;
  cell: string[] = [];
  definitions: CellDefinition[] = [];
  nextDefinition: CellDefinition = { mergeFirst: false, mergeContinue: false, vertical: null };
  header = false;
}

class RtfConverter {
  readonly resources: DocumentResource[] = [];
  private notes: string[] = [];
  private noteCount = { footnote: 0, endnote: 0 };
  private fonts = new Map<number, string>();
  private styles = new Map<number, { name: string; outlineLevel: number | null }>();
  private documentCodePage = "windows-1252";
  private defaultFont: number | null = null;
  private flows: Flow[] = [new Flow()];
  private stack: State[] = [];
  private state: State = {
    destination: "body",
    unicodeSkip: 1,
    font: null,
    format: {},
    hidden: false,
    field: null,
    paragraph: defaultParagraph(),
    listMarker: false,
    note: null,
  };
  private bytes: number[] = [];
  private skipFallback = 0;
  /** Text collected for the current non-body destination (style names, info fields, field instructions). */
  private collected = "";
  private pictHex: string[] = [];
  private pictType: string | null = null;
  private pictWidth = 0;
  private fontEntry: number | null = null;
  private styleEntry: number | null = null;
  private styleEntryOutline: number | null = null;
  private destinationPending = false;
  title?: string;
  author?: string;

  private get flow() {
    return this.flows[this.flows.length - 1]!;
  }

  convert(source: string) {
    let index = 0;
    const length = source.length;
    while (index < length) {
      const char = source[index]!;
      if (char === "{") {
        this.flushBytes();
        this.skipFallback = 0;
        this.stack.push(this.state);
        this.state = {
          ...this.state,
          paragraph: { ...this.state.paragraph },
          format: { ...this.state.format },
          closes: undefined,
        };
        index++;
      } else if (char === "}") {
        this.flushBytes();
        this.skipFallback = 0;
        const closing = this.state;
        this.state = this.stack.pop() ?? this.state;
        closing.closes?.();
        index++;
      } else if (char === "\\") {
        const next = source[index + 1];
        if (next === undefined) break;
        if (/[a-zA-Z]/.test(next)) {
          let end = index + 1;
          while (end < length && /[a-zA-Z]/.test(source[end]!)) end++;
          const word = source.slice(index + 1, end);
          let parameter: number | null = null;
          const numeric = /^-?\d+/.exec(source.slice(end, end + 12));
          if (numeric) {
            parameter = Number(numeric[0]);
            end += numeric[0].length;
          }
          if (source[end] === " ") end++;
          if (word === "bin" && parameter !== null && parameter > 0) {
            // Raw binary data: only pictures carry it.
            if (this.state.destination === "pict") {
              for (let offset = 0; offset < parameter && end + offset < length; offset++)
                this.pictHex.push(
                  source
                    .charCodeAt(end + offset)
                    .toString(16)
                    .padStart(2, "0"),
                );
            }
            index = end + parameter;
            continue;
          }
          this.controlWord(word, parameter);
          index = end;
        } else if (next === "'") {
          const value = parseInt(source.slice(index + 2, index + 4), 16);
          index += 4;
          if (this.skipFallback > 0) {
            this.skipFallback--;
            continue;
          }
          if (Number.isFinite(value)) this.byte(value);
        } else if (next === "*") {
          this.destinationPending = true;
          index += 2;
        } else {
          index += 2;
          if (next === "\\" || next === "{" || next === "}") {
            if (this.skipFallback > 0) this.skipFallback--;
            else this.byte(next.charCodeAt(0));
          } else if (next === "~") this.text(" ");
          else if (next === "-") this.text("­");
          else if (next === "_") this.text("‑");
          else if (next === "\n" || next === "\r") this.controlWord("par", null);
          else if (next === "\t") this.text("\t");
        }
      } else if (char === "\n" || char === "\r") {
        index++;
      } else if (this.state.destination === "skip" || this.state.destination === "pict") {
        // Bulk content no text comes from: skip to the next control character in one step.
        let end = index;
        while (end < length && source[end] !== "\\" && source[end] !== "{" && source[end] !== "}") end++;
        if (this.state.destination === "pict") this.pictHex.push(source.slice(index, end).replace(/[^0-9a-fA-F]/g, ""));
        index = end;
      } else {
        if (this.skipFallback > 0) this.skipFallback--;
        else this.byte(char.charCodeAt(0));
        index++;
      }
    }
    this.flushBytes();
    this.endParagraph();
    this.finishTable(this.flow);
  }

  bodyHtml() {
    return this.flows[0]!.blocks.join("");
  }

  notesHtml() {
    return this.notes.join("");
  }

  // --- Text -------------------------------------------------------------------

  private codePage(): string {
    const font = this.state.font ?? this.defaultFont;
    return (font !== null ? this.fonts.get(font) : undefined) ?? this.documentCodePage;
  }

  private byte(value: number) {
    this.bytes.push(value);
  }

  private flushBytes() {
    if (!this.bytes.length) return;
    const bytes = new Uint8Array(this.bytes);
    this.bytes = [];
    let decoded: string;
    try {
      decoded = new TextDecoder(this.codePage()).decode(bytes);
    } catch {
      // An encoding the platform cannot decode reads as Windows Latin rather than not at all.
      decoded = new TextDecoder("windows-1252").decode(bytes);
    }
    this.emit(decoded);
  }

  private text(value: string) {
    this.flushBytes();
    this.emit(value);
  }

  private emit(value: string) {
    const destination = this.state.destination;
    if (destination === "body") {
      if (this.state.hidden) return;
      // Symbol fonts put bullets in the private-use area (U+F0B7 is Symbol's bullet).
      const text = this.state.listMarker ? value.replace(/[\uf020-\uf0ff]/g, "\u2022") : value;
      this.flow.segments.push({ html: escapeHtml(text), format: this.state.format });
    } else if (
      destination === "stylesheet" ||
      destination === "title" ||
      destination === "author" ||
      destination === "fldinst" ||
      destination === "bkmkstart"
    ) {
      this.collected += value;
      if (destination === "stylesheet" && this.collected.includes(";")) this.endStyleEntry();
    }
  }

  // --- Control words ---------------------------------------------------------------

  private controlWord(word: string, parameter: number | null) {
    const pending = this.destinationPending;
    this.destinationPending = false;
    if (word !== "u") this.flushBytes();
    if (word !== "u") this.skipFallback = 0;
    const state = this.state;
    const on = parameter === null || parameter !== 0;

    if (state.destination === "skip") return;
    if (this.openDestination(word)) return;
    if (pending) {
      // An ignorable destination this converter does not know.
      state.destination = "skip";
      return;
    }

    if (state.destination === "fonttbl") {
      if (word === "f" && parameter !== null) this.fontEntry = parameter;
      else if (word === "fcharset" && this.fontEntry !== null && parameter !== null) {
        const page = CHARSET_CODE_PAGES[parameter];
        if (page) this.fonts.set(this.fontEntry, page);
      } else if (word === "cpg" && this.fontEntry !== null && parameter !== null)
        this.fonts.set(this.fontEntry, codePageLabel(parameter));
      return;
    }
    if (state.destination === "stylesheet") {
      if (word === "s" && parameter !== null) {
        this.styleEntry = parameter;
        this.styleEntryOutline = null;
        this.collected = "";
      } else if (word === "cs" || word === "ds" || word === "ts") {
        this.styleEntry = null;
        this.collected = "";
      } else if (word === "outlinelevel" && parameter !== null) this.styleEntryOutline = parameter;
      return;
    }

    switch (word) {
      case "ansi":
        this.documentCodePage = "windows-1252";
        return;
      case "mac":
        this.documentCodePage = "macintosh";
        return;
      case "ansicpg":
        if (parameter !== null) this.documentCodePage = codePageLabel(parameter);
        return;
      case "deff":
        this.defaultFont = parameter;
        return;
      case "uc":
        state.unicodeSkip = parameter ?? 1;
        return;
      case "u": {
        if (parameter === null) return;
        this.flushBytes();
        this.text(String.fromCharCode(parameter < 0 ? parameter + 65536 : parameter));
        this.skipFallback = state.unicodeSkip;
        return;
      }
      case "f":
        state.font = parameter;
        return;
      case "plain":
        state.format = { href: state.format.href };
        state.hidden = false;
        return;
      case "b":
        state.format.bold = on;
        return;
      case "i":
        state.format.italic = on;
        return;
      case "ul":
      case "uld":
      case "uldash":
      case "uldashd":
      case "uldashdd":
      case "uldb":
      case "ulhwave":
      case "ulldash":
      case "ulth":
      case "ulthd":
      case "ulthdash":
      case "ulwave":
      case "ulw":
        state.format.underline = on;
        return;
      case "ulnone":
        state.format.underline = false;
        return;
      case "strike":
      case "striked":
        state.format.strike = on;
        return;
      case "super":
        state.format.superscript = on;
        state.format.subscript = false;
        return;
      case "sub":
        state.format.subscript = on;
        state.format.superscript = false;
        return;
      case "nosupersub":
        state.format.superscript = false;
        state.format.subscript = false;
        return;
      case "scaps":
        state.format.smallCaps = on;
        return;
      case "v":
        state.hidden = on;
        return;
      case "pard":
        state.paragraph = defaultParagraph();
        return;
      case "ql":
        state.paragraph.alignment = null;
        return;
      case "qc":
        state.paragraph.alignment = "center";
        return;
      case "qr":
        state.paragraph.alignment = "right";
        return;
      case "qj":
      case "qd":
        state.paragraph.alignment = "justify";
        return;
      case "s":
        state.paragraph.style = parameter ?? 0;
        return;
      case "outlinelevel":
        state.paragraph.outlineLevel = parameter;
        return;
      case "intbl":
        state.paragraph.inTable = true;
        return;
      case "par":
      case "sect":
        this.endParagraph();
        return;
      case "line":
        if (state.destination === "body" && !state.hidden) this.flow.segments.push({ html: "<br>", format: null });
        return;
      case "tab":
        this.text("\t");
        return;
      case "cell":
      case "nestcell":
        this.endCell();
        return;
      case "row":
      case "nestrow":
        this.endRow();
        return;
      case "trowd":
        this.flow.definitions = [];
        this.flow.header = false;
        return;
      case "trhdr":
        this.flow.header = true;
        return;
      case "clmgf":
        this.flow.nextDefinition.mergeFirst = true;
        return;
      case "clmrg":
        this.flow.nextDefinition.mergeContinue = true;
        return;
      case "clvmgf":
        this.flow.nextDefinition.vertical = "first";
        return;
      case "clvmrg":
        this.flow.nextDefinition.vertical = "continue";
        return;
      case "cellx":
        this.flow.definitions.push(this.flow.nextDefinition);
        this.flow.nextDefinition = { mergeFirst: false, mergeContinue: false, vertical: null };
        return;
      case "ftnalt":
        if (state.note) state.note.endnote = true;
        return;
      case "chftn":
        // The automatic note number; notes are numbered here, in reference order.
        return;
      case "pngblip":
        this.pictType = "image/png";
        return;
      case "jpegblip":
        this.pictType = "image/jpeg";
        return;
      case "picwgoal":
        if (parameter) this.pictWidth = Math.round(parameter / 15);
        return;
      default: {
        const symbol = SYMBOLS[word];
        if (symbol) this.text(symbol);
      }
    }
  }

  /** Destination control words; true when the word opened one. */
  private openDestination(word: string): boolean {
    const state = this.state;
    switch (word) {
      case "fonttbl":
        state.destination = "fonttbl";
        state.closes = () => {
          this.fontEntry = null;
        };
        return true;
      case "stylesheet":
        state.destination = "stylesheet";
        this.collected = "";
        return true;
      case "info":
        state.destination = "info";
        return true;
      case "title":
      case "author":
        if (state.destination !== "info") return false;
        state.destination = word;
        this.collected = "";
        state.closes = () => {
          const value = this.collected.trim();
          if (value) this[word] = value;
          this.collected = "";
        };
        return true;
      case "pict":
        state.destination = "pict";
        this.pictHex = [];
        this.pictType = null;
        this.pictWidth = 0;
        state.closes = () => this.endPicture();
        return true;
      case "listtext":
      case "pntext":
        state.listMarker = true;
        return true;
      case "upr":
      case "ud":
        // `\upr{ansi}{\*\ud{unicode}}` inside `\info`: both are read; the Unicode one comes last and wins.
        return state.destination === "info";
      case "shppict":
        // The picture Word stores for readers that understand pictures: read it.
        return true;
      case "field":
        state.field = { instruction: "" };
        return true;
      case "fldinst":
        state.destination = "fldinst";
        this.collected = "";
        state.closes = () => {
          if (state.field) state.field.instruction += this.collected;
          this.collected = "";
        };
        return true;
      case "fldrslt": {
        const href = state.field ? fieldHyperlink(state.field.instruction) : undefined;
        state.destination = "body";
        if (href) state.format.href = href;
        return true;
      }
      case "bkmkstart":
        state.destination = "bkmkstart";
        this.collected = "";
        state.closes = () => {
          const name = this.collected.trim();
          this.collected = "";
          if (name) this.flow.segments.push({ html: `<a id="${escapeHtml(anchorId(name))}"></a>`, format: null });
        };
        return true;
      case "footnote":
        this.openNote(state);
        return true;
      default:
        if (SKIPPED_DESTINATIONS.has(word)) {
          state.destination = "skip";
          return true;
        }
        // Inside `\info`, every other group (`\creatim`, `\company`, …) is metadata this reader does not show.
        if (state.destination === "info") {
          state.destination = "skip";
          return true;
        }
        return false;
    }
  }

  // --- Structure ---------------------------------------------------------------------

  private endStyleEntry() {
    const [name] = this.collected.split(";");
    if (this.styleEntry !== null)
      this.styles.set(this.styleEntry, { name: (name ?? "").trim(), outlineLevel: this.styleEntryOutline });
    this.styleEntry = null;
    this.styleEntryOutline = null;
    this.collected = "";
  }

  private paragraphMarkup(): string | null {
    const flow = this.flow;
    const inline = renderInline(flow.segments);
    flow.segments = [];
    if (!hasVisibleContent(inline)) {
      const anchors = inline.match(/<a id="[^"]*"><\/a>/g)?.join("") ?? "";
      return anchors || null;
    }
    const properties = this.state.paragraph;
    const style = this.styles.get(properties.style);
    const name = style?.name.toLowerCase() ?? "";
    const heading = /^heading\s*([1-9])$/.exec(name);
    const level = properties.outlineLevel ?? style?.outlineLevel ?? (heading ? Number(heading[1]) - 1 : null);
    if (name === "title") return paragraphHtml("h1", inline, properties.alignment);
    if (name === "subtitle") return paragraphHtml("p", inline, properties.alignment, "subtitle");
    if (level !== null && level >= 0 && level < 9)
      return paragraphHtml(`h${Math.min(level + 1, 6)}`, inline, properties.alignment);
    if (/^((intense )?quote|block text|quotations)$/.test(name))
      return `<blockquote>${paragraphHtml("p", inline, properties.alignment)}</blockquote>`;
    return paragraphHtml("p", inline, properties.alignment);
  }

  private endParagraph() {
    if (this.state.destination !== "body") return;
    const flow = this.flow;
    const html = this.paragraphMarkup();
    if (this.state.paragraph.inTable) {
      if (html) flow.cell.push(html);
      return;
    }
    this.finishTable(flow);
    if (html) flow.blocks.push(html);
  }

  private endCell() {
    const flow = this.flow;
    const html = this.paragraphMarkup();
    if (html) flow.cell.push(html);
    (flow.row ??= []).push(flow.cell.join(""));
    flow.cell = [];
  }

  private endRow() {
    const flow = this.flow;
    if (!flow.row) return;
    flow.rows.push({ cells: flow.row, header: flow.header, definitions: flow.definitions });
    flow.row = null;
  }

  private finishTable(flow: Flow) {
    if (!flow.rows.length) return;
    type Cell = { html: string; column: number; colspan: number; rowspan: number; covered: boolean };
    const grid: Cell[][] = flow.rows.map((row) => {
      const cells: Cell[] = [];
      row.cells.forEach((html, index) => {
        const definition = row.definitions[index];
        const previous = cells[cells.length - 1];
        if (definition?.mergeContinue && previous) {
          previous.colspan++;
          cells.push({ html: "", column: index, colspan: 1, rowspan: 1, covered: true });
          return;
        }
        cells.push({ html, column: index, colspan: 1, rowspan: 1, covered: definition?.vertical === "continue" });
      });
      return cells;
    });
    grid.forEach((cells, rowIndex) => {
      for (const cell of cells) {
        if (!cell.covered || flow.rows[rowIndex]!.definitions[cell.column]?.vertical !== "continue") continue;
        for (let above = rowIndex - 1; above >= 0; above--) {
          const owner = grid[above]!.find((candidate) => candidate.column === cell.column);
          if (!owner) break;
          if (!owner.covered) {
            owner.rowspan++;
            break;
          }
        }
      }
    });
    const body = grid
      .map((cells, rowIndex) => {
        const tag = flow.rows[rowIndex]!.header ? "th" : "td";
        return `<tr>${cells
          .filter((cell) => !cell.covered)
          .map(
            (cell) =>
              `<${tag}${cell.colspan > 1 ? ` colspan="${cell.colspan}"` : ""}${cell.rowspan > 1 ? ` rowspan="${cell.rowspan}"` : ""}>${cell.html}</${tag}>`,
          )
          .join("")}</tr>`;
      })
      .join("");
    flow.blocks.push(`<table><tbody>${body}</tbody></table>`);
    flow.rows = [];
  }

  private openNote(state: State) {
    const parent = this.flow;
    const flow = new Flow();
    const note = { endnote: false };
    this.flows.push(flow);
    state.destination = "body";
    state.paragraph = defaultParagraph();
    state.format = {};
    state.note = note;
    state.closes = () => {
      this.flushBytes();
      const html = this.paragraphMarkup();
      if (html) flow.blocks.push(html);
      this.finishTable(flow);
      this.flows.pop();
      const kind = note.endnote ? "endnote" : "footnote";
      this.noteCount[kind]++;
      const label = kind === "endnote" ? `*${this.noteCount[kind]}` : String(this.noteCount[kind]);
      const id = `${kind}-${this.noteCount[kind]}`;
      this.notes.push(noteHtml(id, kind, label, flow.blocks.join("")));
      parent.segments.push({ html: noteReferenceHtml(id, label), format: null });
    };
  }

  private endPicture() {
    const hex = this.pictHex.join("");
    this.pictHex = [];
    if (!this.pictType || hex.length < 16 || this.state.destination !== "body") return;
    const bytes = new Uint8Array(hex.length >> 1);
    for (let index = 0; index < bytes.length; index++) bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    const index = this.resources.length;
    this.resources.push({ mime: this.pictType, read: async () => bytes });
    const width = this.pictWidth > 0 ? ` width="${this.pictWidth}"` : "";
    this.flow.segments.push({ html: `<img src="${resourceSrc(index)}" alt=""${width}>`, format: null });
  }
}

/** The target of a `HYPERLINK "url"` or `HYPERLINK \l "bookmark"` field. */
function fieldHyperlink(instruction: string): string | undefined {
  const match = /^\s*HYPERLINK\s+(.*)$/i.exec(instruction);
  if (!match) return undefined;
  const rest = match[1]!;
  const local = /\\l\s+"([^"]+)"/i.exec(rest);
  if (local) return `#${anchorId(local[1]!)}`;
  const url = /"([^"]+)"/.exec(rest)?.[1] ?? /^(\S+)/.exec(rest.trim())?.[1];
  return safeHref(url);
}

export function convertRtf(bytes: Uint8Array): ConvertedDocument {
  // Every byte as the character with its value: the stream is 7-bit control syntax around text in
  // the document's code pages, decoded later. (The WHATWG "latin1" decoder is windows-1252 and
  // would remap 0x80–0x9F.)
  let source = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    source += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  if (!source.trimStart().startsWith("{\\rtf")) throw new Error("Not an RTF document");
  const converter = new RtfConverter();
  converter.convert(source);
  const bodyHtml = converter.bodyHtml();
  const text = bodyHtml.replace(/<[^>]*>/g, " ");
  return {
    title: converter.title,
    author: converter.author,
    language: inferBookLanguage(text) ?? "und",
    bodyHtml,
    notesHtml: converter.notesHtml(),
    style: DOCUMENT_STYLE,
    resources: converter.resources,
  };
}
