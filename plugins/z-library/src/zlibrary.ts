/**
 * Pure Z-Library HTML and URL helpers. Search results are server-rendered
 * `<z-bookcard>` elements whose attributes already carry everything a download
 * needs, including the `/dl/{token}` path; the functions here read that markup
 * without a DOM.
 */

export type ZlibBook = {
  id: string;
  isbn: string;
  /** Book page path, e.g. `/book/Ej8q7Dmrv9/三体.html`. */
  href: string;
  /** Download path, e.g. `/dl/ABVGVr08wz`. */
  download: string;
  publisher: string;
  language: string;
  year: string;
  /** Lowercase extension, e.g. `epub`. */
  extension: string;
  filesize: string;
  rating: string;
  quality: string;
  title: string;
  author: string;
  note: string;
  coverUrl: string | null;
};

export type SearchOrder = "popular" | "bestmatch" | "date" | "titleA" | "title" | "year" | "filesize" | "filesizeA";

export type SearchFilters = {
  query: string;
  language?: string;
  extension?: string;
  yearFrom?: string;
  yearTo?: string;
  order?: SearchOrder;
};

export type SearchPage = {
  books: ZlibBook[];
  hasNext: boolean;
};

export const SEARCH_ORDERS: readonly SearchOrder[] = [
  "popular",
  "bestmatch",
  "date",
  "titleA",
  "title",
  "year",
  "filesize",
  "filesizeA",
];

export const SEARCH_LANGUAGES = [
  "arabic",
  "bengali",
  "chinese",
  "dutch",
  "english",
  "french",
  "german",
  "greek",
  "hindi",
  "indonesian",
  "italian",
  "japanese",
  "korean",
  "polish",
  "portuguese",
  "russian",
  "spanish",
  "turkish",
  "ukrainian",
  "vietnamese",
] as const;

export const SEARCH_EXTENSIONS = ["EPUB", "PDF", "MOBI", "AZW3", "FB2", "TXT", "DJVU", "CBZ", "CBR"] as const;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (entity[0] === "#") {
      const hex = entity[1] === "x" || entity[1] === "X";
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? whole;
  });
}

export function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function parseAttributes(source: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const pattern = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of source.matchAll(pattern)) {
    const name = match[1]!.toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attributes[name] = decodeEntities(value);
  }
  return attributes;
}

function slot(inner: string, name: string): string {
  const pattern = new RegExp(`<div[^>]*\\bslot=["']${name}["'][^>]*>([\\s\\S]*?)<\\/div>`, "i");
  return stripTags(pattern.exec(inner)?.[1] ?? "");
}

function coverOf(inner: string): string | null {
  const tag = /<img\b[^>]*>/i.exec(inner)?.[0];
  if (!tag) return null;
  const attributes = parseAttributes(tag);
  const url = attributes["data-src"] || attributes.src || "";
  return /^https?:\/\//i.test(url) ? url : null;
}

/** Books on one server-rendered search page, in result order. */
export function parseSearchPage(html: string, page = 1): SearchPage {
  const books: ZlibBook[] = [];
  const pattern = /<z-bookcard\b([^>]*)>([\s\S]*?)<\/z-bookcard>/gi;
  for (const match of html.matchAll(pattern)) {
    const attributes = parseAttributes(match[1] ?? "");
    if (attributes.deleted === "1") continue;
    const download = attributes.download?.trim() ?? "";
    if (!download.startsWith("/dl/")) continue;
    books.push({
      id: attributes.id ?? "",
      isbn: attributes.isbn ?? "",
      href: attributes.href ?? "",
      download,
      publisher: attributes.publisher ?? "",
      language: attributes.language ?? "",
      year: attributes.year ?? "",
      extension: (attributes.extension ?? "").toLowerCase(),
      filesize: attributes.filesize ?? "",
      rating: attributes.rating ?? "",
      quality: attributes.quality ?? "",
      title: slot(match[2] ?? "", "title") || attributes.title || "",
      author: slot(match[2] ?? "", "author") || attributes.author || "",
      note: slot(match[2] ?? "", "note"),
      coverUrl: coverOf(match[2] ?? ""),
    });
  }
  return { books, hasNext: hasNextPage(html, page) };
}

export function hasNextPage(html: string, page: number): boolean {
  for (const match of html.matchAll(/href=["']([^"']*[?&](?:amp;)?page=\d+[^"']*)["']/gi)) {
    const href = decodeEntities(match[1] ?? "");
    const pageMatch = /[?&]page=(\d+)/.exec(href);
    if (pageMatch && Number(pageMatch[1]) > page) return true;
  }
  return false;
}

export function buildSearchPath(filters: SearchFilters, page: number): string {
  const params = new URLSearchParams();
  params.set("q", filters.query.trim());
  if (page > 1) params.set("page", String(page));
  if (filters.order) params.set("order", filters.order);
  if (filters.language) params.append("languages[]", filters.language);
  if (filters.extension) params.append("extensions[]", filters.extension.toUpperCase());
  if (filters.yearFrom) params.set("yearFrom", filters.yearFrom);
  if (filters.yearTo) params.set("yearTo", filters.yearTo);
  return `/s/?${params.toString()}`;
}

/**
 * Z-Library’s server-side filters can be loose or stale for some mirrors, so
 * the chosen constraints are applied again to the returned cards. A card that
 * carries no value for a field is kept rather than guessed at.
 */
export function filterBooks(books: ZlibBook[], filters: SearchFilters): ZlibBook[] {
  const extension = filters.extension?.toLowerCase() ?? "";
  const language = filters.language?.toLowerCase() ?? "";
  const from = /^\d{4}$/.test(filters.yearFrom ?? "") ? Number(filters.yearFrom) : null;
  const to = /^\d{4}$/.test(filters.yearTo ?? "") ? Number(filters.yearTo) : null;
  return books.filter((book) => {
    if (extension && book.extension && book.extension !== extension) return false;
    if (language && book.language && book.language.toLowerCase() !== language) return false;
    if (book.year && /^\d{4}$/.test(book.year)) {
      const year = Number(book.year);
      if (from !== null && year < from) return false;
      if (to !== null && year > to) return false;
    }
    return true;
  });
}

export function parseProfile(html: string): { loggedIn: boolean; name: string | null; dailyLimit: string | null } {
  const loggedIn = /navigation-user-card-element\s+logged\b/i.test(html) || /href=["']\/logout["']/i.test(html);
  if (!loggedIn) return { loggedIn: false, name: null, dailyLimit: null };
  const nameMatch = /<div[^>]*class=["'][^"']*user-card__name[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(html);
  const name = nameMatch ? stripTags(nameMatch[1] ?? "") : null;
  let dailyLimit: string | null = null;
  const limitAt = html.indexOf("Daily limit");
  if (limitAt >= 0) {
    const before = html.slice(Math.max(0, limitAt - 800), limitAt);
    const titles = [
      ...before.matchAll(/<div[^>]*class=["'][^"']*caret-scroll__title[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi),
    ];
    const last = titles[titles.length - 1];
    const text = last ? stripTags(last[1] ?? "") : "";
    if (/^[\d\s]+\/[\d\s]+$/.test(text) || (text.length > 0 && text.length <= 40)) dailyLimit = text;
  }
  return { loggedIn, name: name || null, dailyLimit };
}

/** The visible error message on a failed login form, if any. */
export function parseLoginError(html: string): string | null {
  const match = /<div[^>]*class=["'][^"']*(?:form-error|validation-error)[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(html);
  const text = match ? stripTags(match[1] ?? "") : "";
  return text || null;
}

export function loginErrorCode(message: string | null): "invalid-credentials" | "login-failed" {
  const text = (message ?? "").toLowerCase();
  if (text.includes("incorrect email or password") || text.includes("invalid email or password"))
    return "invalid-credentials";
  return "login-failed";
}

export function sanitizeFilename(value: string): string {
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 180)
    .trim();
  return cleaned || "book";
}

export function parseContentDisposition(value: string | null): string | null {
  if (!value) return null;
  const extended = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(value)?.[1]?.trim();
  if (extended) {
    try {
      return sanitizeFilename(decodeURIComponent(extended.replace(/^["']|["']$/g, "")));
    } catch {
      return sanitizeFilename(extended);
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(value);
  const raw = (plain?.[1] ?? plain?.[2] ?? "").trim();
  return raw ? sanitizeFilename(decodeEntities(raw)) : null;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  epub: "application/epub+zip",
  pdf: "application/pdf",
  mobi: "application/x-mobipocket-ebook",
  azw3: "application/vnd.amazon.ebook",
  azw: "application/vnd.amazon.ebook",
  fb2: "application/x-fictionbook+xml",
  txt: "text/plain",
  html: "text/html",
  htm: "text/html",
  cbz: "application/vnd.comicbook+zip",
  cbr: "application/vnd.comicbook-rar",
  cb7: "application/vnd.comicbook+7z",
  cbt: "application/vnd.comicbook+tar",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  odt: "application/vnd.oasis.opendocument.text",
  rtf: "application/rtf",
  md: "text/markdown",
  djvu: "image/vnd.djvu",
};

const EXTENSION_BY_MIME: Record<string, string> = {
  "application/epub+zip": "epub",
  "application/pdf": "pdf",
  "application/x-mobipocket-ebook": "mobi",
  "application/vnd.amazon.ebook": "azw3",
  "application/x-fictionbook+xml": "fb2",
  "text/plain": "txt",
  "text/html": "html",
};

export function mimeTypeForExtension(extension: string): string {
  return MIME_BY_EXTENSION[extension.toLowerCase()] ?? "application/octet-stream";
}

export function extensionForMime(mimeType: string | null): string | null {
  if (!mimeType) return null;
  const base = mimeType.split(";")[0]!.trim().toLowerCase();
  return EXTENSION_BY_MIME[base] ?? null;
}

const LANGUAGE_TAGS: Record<string, string> = {
  arabic: "ar",
  armenian: "hy",
  azerbaijani: "az",
  bengali: "bn",
  bulgarian: "bg",
  catalan: "ca",
  chinese: "zh",
  croatian: "hr",
  czech: "cs",
  danish: "da",
  dutch: "nl",
  english: "en",
  estonian: "et",
  finnish: "fi",
  french: "fr",
  georgian: "ka",
  german: "de",
  greek: "el",
  hebrew: "he",
  hindi: "hi",
  hungarian: "hu",
  indonesian: "id",
  italian: "it",
  japanese: "ja",
  korean: "ko",
  latvian: "lv",
  lithuanian: "lt",
  norwegian: "no",
  persian: "fa",
  polish: "pl",
  portuguese: "pt",
  romanian: "ro",
  russian: "ru",
  serbian: "sr",
  slovak: "sk",
  slovene: "sl",
  spanish: "es",
  swedish: "sv",
  thai: "th",
  turkish: "tr",
  ukrainian: "uk",
  urdu: "ur",
  vietnamese: "vi",
};

export function languageTag(name: string): string | null {
  return LANGUAGE_TAGS[name.trim().toLowerCase()] ?? null;
}

export function isbnOf(value: string): string | null {
  const bare = value.replace(/[\s‐‑–—-]/g, "").toUpperCase();
  return /^(\d{9}[\dX]|\d{13})$/.test(bare) ? bare : null;
}

export function filesizeBytes(filesize: string): number | null {
  const match = /([\d.]+)\s*(B|KB|MB|GB)\b/i.exec(filesize);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;
  const unit = match[2]!.toUpperCase();
  const factor = unit === "GB" ? 1024 ** 3 : unit === "MB" ? 1024 ** 2 : unit === "KB" ? 1024 : 1;
  return Math.round(amount * factor);
}

/** A book page URL on the chosen mirror. */
export function bookPageUrl(baseUrl: string, book: Pick<ZlibBook, "href">): string | null {
  if (!book.href) return null;
  try {
    return new URL(book.href, `${baseUrl.replace(/\/+$/, "")}/`).toString();
  } catch {
    return null;
  }
}

export type ParsedCookie = { name: string; value: string; expired: boolean };

/**
 * Set-Cookie headers are exposed by the native transport joined with commas.
 * A cookie value is the only place a comma can also be, so each cookie starts
 * after a comma followed by `name=`, never after the comma in an Expires date.
 * `Expires=Thu, 01 Jan 1970 …` therefore stays inside its cookie.
 */
export function parseSetCookieHeader(header: string): ParsedCookie[] {
  const cookies: ParsedCookie[] = [];
  for (const part of header.split(/,(?=\s*[^=;,\s]+=)/)) {
    const segments = part.split(";").map((segment) => segment.trim());
    const first = segments.shift() ?? "";
    const eq = first.indexOf("=");
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    if (!name) continue;
    const expired = segments.some(
      (segment) => /^max-age\s*=\s*(0|-\d+)$/i.test(segment) || /^expires\s*=\s*thu,\s*01\s+jan\s+1970/i.test(segment),
    );
    cookies.push({ name, value, expired });
  }
  return cookies;
}
