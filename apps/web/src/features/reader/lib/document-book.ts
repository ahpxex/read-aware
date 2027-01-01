/**
 * foliate-compatible books assembled app-side from one HTML body: plain text,
 * single-file HTML, and the word-processor and markup documents (DOCX, ODT,
 * RTF, Markdown) whose converters produce that body.
 *
 * The engine has no loader for these formats, so the app builds the same
 * section/toc contract `view.open()` expects (the plugin-served virtual books
 * use it too); they read with the same pagination, selection, CFI-anchored
 * annotations, and progress model as an EPUB. Nothing here touches the
 * vendored engine.
 *
 * What this module emits is a persisted contract: annotations and reading
 * positions are CFIs into these section documents, and a book's content
 * version is its file hash. A converter or splitting change that moves
 * elements around therefore moves every stored anchor of every such book;
 * keep the output deterministic and change its structure only deliberately.
 */
import { isParseFailure } from "@foliate/errors";
import { createLogger } from "@/platform/logger";
import { escapeHtml, wrapSectionHtml } from "./section-document";
import type { FoliateBook } from "./foliate-engine";

/**
 * Embedded media a converter references from its body as `src="ra-resource:<n>"`.
 * The bytes stay in the source until a section document is built, and arrive
 * as `data:` URLs — the section CSP admits no other local image origin.
 */
export type DocumentResource = { mime: string; read: () => Promise<Uint8Array> };

export type ConvertedDocument = {
  title?: string;
  author?: string;
  language: string;
  /** Top-level body markup; `h1`/`h2` children are chapter boundaries. */
  bodyHtml: string;
  /** Stylesheet text carried into every section. */
  style?: string;
  /** Notes referenced from the body, gathered into one non-linear section. */
  notesHtml?: string;
  resources?: readonly DocumentResource[];
};

export type BuiltSection = {
  id: string;
  /** The heading the text carried, rendered at the top of the section. */
  title?: string;
  /** What the table of contents shows — falls back to the title. */
  label?: string;
  html: string;
  /**
   * Ids the section's heading carried. The heading is re-rendered from its
   * text, so links to these land at the section's start.
   */
  anchors?: string[];
};

const log = createLogger("reader");

/** Placeholder scheme for embedded media; see `DocumentResource`. */
export const resourceSrc = (index: number) => `ra-resource:${index}`;
const RESOURCE_PATTERN = /ra-resource:(\d+)/g;

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const EXTERNAL = /^(https?:|mailto:)/i;
/** The media types a resource may declare: an image type, nothing that could close the attribute it lands in. */
const IMAGE_TYPE = /^image\/[a-z0-9.+-]+$/;

/** Id of the section that collects a document's notes. */
const NOTES_SECTION_ID = "notes";

export function buildDocumentFoliateBook(document: ConvertedDocument): FoliateBook {
  const parsed = new DOMParser().parseFromString(
    `<!DOCTYPE html><html><head></head><body>${document.bodyHtml}</body></html>`,
    "text/html",
  );
  const sections = splitHtmlBody(parsed);
  return assembleBook(sections, {
    // A document without a title of its own has none: the file name is the
    // library's fallback, not metadata the engine should report.
    title: document.title ?? "",
    author: document.author,
    language: document.language,
    sectionStyle: document.style ?? "",
    notesHtml: document.notesHtml,
    resources: document.resources ?? [],
  });
}

/**
 * Cut an HTML body at its top-level headings. A document with fewer than two
 * of them stays one section — splitting it would invent structure the author
 * did not write.
 */
export function splitHtmlBody(doc: Document): BuiltSection[] {
  const body = doc.body ?? doc.documentElement;
  const children = Array.from(body.children);
  const headingAt = (element: Element) =>
    /^h[12]$/i.test(element.tagName) ? element.textContent?.trim() || undefined : null;

  const headingCount = children.filter((child) => headingAt(child) !== null).length;
  if (headingCount < 2) {
    return [{ id: "html-0", html: body.innerHTML }];
  }

  const sections: BuiltSection[] = [];
  let current: { title?: string; parts: string[]; anchors: string[] } | null = null;
  const flush = () => {
    if (current && (current.title || current.parts.join("").trim())) {
      sections.push({
        id: `html-${sections.length}`,
        title: current.title,
        html: current.parts.join(""),
        ...(current.anchors.length ? { anchors: current.anchors } : {}),
      });
    }
    current = null;
  };

  for (const node of Array.from(body.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      // Text that stands in no element belongs to the chapter all the same.
      (current ??= { parts: [], anchors: [] }).parts.push(escapeHtml(node.textContent ?? ""));
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const child = node as Element;
    const heading = headingAt(child);
    if (heading !== null) {
      flush();
      const anchors = [child, ...Array.from(child.querySelectorAll("[id]"))].map((node) => node.id).filter(Boolean);
      current = { title: heading, parts: [], anchors };
      continue;
    }
    current ??= { parts: [], anchors: [] };
    current.parts.push(child.outerHTML);
  }
  flush();
  return sections.length ? sections : [{ id: "html-0", html: body.innerHTML }];
}

type AssemblyOptions = {
  title: string;
  author?: string;
  language: string;
  sectionStyle: string;
  notesHtml?: string;
  resources?: readonly DocumentResource[];
};

export function assembleBook(built: BuiltSection[], options: AssemblyOptions): FoliateBook {
  const resources = options.resources ?? [];
  const linear = built.length ? built : [{ id: "text-0", html: "" }];
  const notes = options.notesHtml?.trim() ? { id: NOTES_SECTION_ID, html: options.notesHtml } : null;
  const all: Array<BuiltSection & { linear: "yes" | "no" }> = [
    ...linear.map((section) => ({ ...section, linear: "yes" as const })),
    ...(notes ? [{ ...notes, linear: "no" as const }] : []),
  ];
  const docs = all.map((section) =>
    wrapSectionHtml(section.html, section.title, options.language, options.sectionStyle),
  );
  const ids = all.map((section) => section.id);
  const fragmentSections = indexFragments(docs);
  all.forEach((section, index) => {
    for (const anchor of section.anchors ?? []) if (!fragmentSections.has(anchor)) fragmentSections.set(anchor, index);
  });

  const withResources = async (html: string) => {
    const wanted = new Set(Array.from(html.matchAll(RESOURCE_PATTERN), (match) => Number(match[1])));
    if (!wanted.size) return html;
    const urls = new Map<number, string>();
    for (const index of wanted) {
      const resource = resources[index];
      // A dangling reference renders as a broken image rather than failing the section.
      urls.set(index, resource ? await dataUrl(resource) : "");
    }
    return html.replace(RESOURCE_PATTERN, (_match, index: string) => urls.get(Number(index)) ?? "");
  };

  return {
    metadata: {
      title: options.title,
      author: options.author ?? "",
      language: options.language,
    },
    sections: all.map((section, index) => {
      let url: string | null = null;
      return {
        id: section.id,
        linear: section.linear,
        size: docs[index]!.length,
        load: async () =>
          (url ??= URL.createObjectURL(new Blob([await withResources(docs[index]!)], { type: "text/html" }))),
        unload: () => {
          if (url) {
            URL.revokeObjectURL(url);
            url = null;
          }
        },
        createDocument: async () => new DOMParser().parseFromString(await withResources(docs[index]!), "text/html"),
        // In-document links (`#note-3`) name an element, wherever the split put it.
        resolveHref: (href: string) => (href.startsWith("#") ? `${section.id}${href}` : href),
      };
    }),
    // A single untitled section means the book has no navigation worth
    // showing; `ensureUsableToc` would otherwise synthesize one per chunk.
    toc: linear
      .map((section, index) => ({
        label: section.label || section.title || `${index + 1}`,
        href: section.id,
      }))
      .filter(() => linear.length > 1 || Boolean(linear[0]!.title)),
    resolveHref: (href: string) => {
      // A URL with a scheme is not a place in this book.
      if (SCHEME.test(href)) return undefined;
      const [base = "", rawFragment] = href.split("#");
      const fragment = rawFragment ? safeDecode(rawFragment) : "";
      const byFragment = fragment ? fragmentSections.get(fragment) : undefined;
      const byId = ids.indexOf(base);
      const index = byFragment ?? (byId < 0 ? 0 : byId);
      return {
        index,
        anchor: (doc: Document) => (fragment ? doc.getElementById(fragment) : null),
      };
    },
    splitTOCHref: (href: string) => [href.split("#")[0], null],
    getTOCFragment: (doc: Document) => doc.documentElement,
    // Only web and mail addresses leave the book; any other scheme goes nowhere.
    isExternal: (href: string) => EXTERNAL.test(href),
  };
}

/** Which section each element id landed in, so a link reaches it across a split. */
function indexFragments(docs: readonly string[]): Map<string, number> {
  const sections = new Map<string, number>();
  docs.forEach((html, index) => {
    for (const match of html.matchAll(/\sid="([^"]+)"/g)) {
      const id = decodeAttribute(match[1]!);
      if (!sections.has(id)) sections.set(id, index);
    }
  });
  return sections;
}

const decodeAttribute = (value: string) =>
  value.includes("&")
    ? (new DOMParser().parseFromString(`<p>${value}</p>`, "text/html").body.textContent ?? value)
    : value;

const safeDecode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    // A literal `%` in an author's id is not an escape; the raw value is the id.
    return value;
  }
};

async function dataUrl(resource: DocumentResource): Promise<string> {
  if (!IMAGE_TYPE.test(resource.mime)) return "";
  let bytes: Uint8Array;
  try {
    bytes = await resource.read();
  } catch (error) {
    if (!isParseFailure(error)) throw error;
    // The text around a damaged picture is the document's all the same.
    log.warn("A picture of the document could not be read", error);
    return "";
  }
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return `data:${resource.mime};base64,${btoa(binary)}`;
}

/** The note-reference marker every converter emits: the engine shows the target in its note popover. */
export function noteReferenceHtml(noteId: string, label: string): string {
  return `<a href="#${escapeHtml(noteId)}" role="doc-noteref"><sup>${escapeHtml(label)}</sup></a>`;
}

/** One collected note; `kind` decides whether the engine treats it as a footnote or an endnote. */
export function noteHtml(noteId: string, kind: "footnote" | "endnote", label: string, bodyHtml: string): string {
  return `<aside id="${escapeHtml(noteId)}" role="doc-${kind}"><p class="note-label">${escapeHtml(label)}</p>${bodyHtml}</aside>`;
}

export function stripExtension(fileName: string): string {
  return fileName.replace(/\.[^./\\]+$/, "") || fileName;
}
