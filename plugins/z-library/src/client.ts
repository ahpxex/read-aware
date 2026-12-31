/**
 * The Z-Library session and download client. It keeps the DiamWall cookie jar
 * and proof-of-work token, signs in with the reader’s email and password,
 * searches the rendered catalogue, and streams a chosen file into the library
 * through the resource + import APIs.
 */
import type { PluginContext, PluginNetworkChunk, PluginNetworkStream } from "@read-aware/plugin-types";
import { accessPageDwid, isChallengeHtml, solveChallenge } from "./challenge";
import {
  buildSearchPath,
  extensionForMime,
  filterBooks,
  isbnOf,
  languageTag,
  loginErrorCode,
  mimeTypeForExtension,
  parseContentDisposition,
  parseLoginError,
  parseProfile,
  parseSearchPage,
  parseSetCookieHeader,
  sanitizeFilename,
  type SearchFilters,
  type ZlibBook,
} from "./zlibrary";

export const SITE_OPTIONS = [
  "z-library.sk",
  "z-lib.sk",
  "1lib.sk",
  "z-library.gy",
  "z-library.ec",
  "z-lib.gd",
] as const;

export type ZlibSite = (typeof SITE_OPTIONS)[number];
export const DEFAULT_SITE: ZlibSite = "z-library.sk";

const CONFIG_KEY = "config";
const COOKIE_KEY = "cookies";
const DOWNLOADS_KEY = "downloads";
const SECRET_PASSWORD = "password";
const SECRET_SESSION_KEY = "session_key";
const SECRET_SESSION_USER = "session_user";
const DOWNLOAD_CHUNK = 512 * 1024;
const SNIPPET_BYTES = 24 * 1024;
const ACCOUNT_FRESH_MS = 60_000;
const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";

export class ZlibError extends Error {
  readonly code: string;
  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = "ZlibError";
    this.code = code;
  }
}

export function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code ? code : "unknown";
}

export type AccountState = {
  loggedIn: boolean;
  name: string | null;
  email: string;
  dailyLimit: string | null;
  site: ZlibSite;
  /** Stable failure code from the last attempt, or null. */
  error: string | null;
};

export type DownloadOutcome = {
  status: "imported" | "duplicate";
  book: { id: string; title: string; author?: string };
  warnings: number;
};

export type DownloadHooks = {
  onProgress?: (received: number, total: number | null) => void;
  onImporting?: () => void;
  signal?: AbortSignal;
};

type LibraryDomain = NonNullable<PluginContext["domains"]["library"]>;
type ImportReceipt = Awaited<ReturnType<NonNullable<LibraryDomain["commands"]>["books"]["importResource"]>>;

export type CoverImage = { bytes: ArrayBuffer; mimeType: string };

type StoredConfig = { email?: unknown; site?: unknown };
type Jar = Record<string, string>;
type Jars = Record<string, Jar>;
type HttpResult = { status: number; url: string; headers: Headers; text: string };

type RequestOptions = {
  method?: "GET" | "POST";
  body?: string;
  headers?: Record<string, string>;
  referer?: string;
  signal?: AbortSignal;
};

function normalizeSite(value: unknown): ZlibSite {
  return typeof value === "string" && (SITE_OPTIONS as readonly string[]).includes(value)
    ? (value as ZlibSite)
    : DEFAULT_SITE;
}

function cookieString(cookies: Jar): string {
  return Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

function streamHeader(headers: [string, string][], name: string): string | null {
  const wanted = name.toLowerCase();
  for (const [key, value] of headers) if (key.toLowerCase() === wanted) return value;
  return null;
}

function codePoints(text: string, max: number): string {
  const points = Array.from(text.trim());
  return points.length > max ? points.slice(0, max).join("").trimEnd() : points.join("");
}

function importErrorCode(error: unknown): string {
  const code = errorCode(error);
  if (code === "book/unsupported-format" || code === "book/unsupported-encryption") return code;
  return "import-failed";
}

function classifyDownloadFailure(status: number, snippet: string): string {
  if (isChallengeHtml(snippet)) return "challenge-failed";
  if (/log\s*in|sign\s*in|password/i.test(snippet)) return "session-expired";
  if (/daily\s+limit|download\s+limit|limit\s+(?:is\s+)?reached/i.test(snippet)) return "quota-exceeded";
  return status === 503 || status === 513 || status === 517 ? "challenge-failed" : "download-failed";
}

export class ZlibClient {
  private jars: Jars | null = null;
  private readonly coverCache = new Map<string, CoverImage>();
  private account: AccountState | null = null;
  private accountAt = 0;

  constructor(private readonly ctx: PluginContext) {}

  private get storage() {
    return this.ctx.services.storage;
  }

  private get secrets() {
    return this.ctx.services.secrets;
  }

  private get network() {
    const network = this.ctx.services.network;
    if (!network) throw new ZlibError("network", "Network service is unavailable");
    return network;
  }

  private get resources() {
    return this.ctx.services.resources;
  }

  private get library() {
    const library = this.ctx.domains.library;
    if (!library?.queries || !library.commands) throw new ZlibError("import-failed", "Library access is unavailable");
    return library;
  }

  readConfig(): { email: string; site: ZlibSite } {
    const stored = this.storage.get<StoredConfig>(CONFIG_KEY);
    return {
      email: typeof stored?.email === "string" ? stored.email : "",
      site: normalizeSite(stored?.site),
    };
  }

  async writeConfig(patch: { email?: string; site?: ZlibSite }): Promise<void> {
    const current = this.readConfig();
    const next = {
      email: patch.email !== undefined ? patch.email.trim() : current.email,
      site: patch.site !== undefined ? normalizeSite(patch.site) : current.site,
    };
    await this.storage.set(CONFIG_KEY, next);
  }

  baseUrl(): string {
    return `https://${this.readConfig().site}`;
  }

  private baseHost(): string {
    return new URL(this.baseUrl()).host;
  }

  private ensureJars(): Jars {
    if (!this.jars) {
      const stored = this.storage.get<Jars>(COOKIE_KEY);
      this.jars = stored && typeof stored === "object" ? { ...stored } : {};
    }
    return this.jars;
  }

  private jarFor(host: string): Jar {
    const jars = this.ensureJars();
    if (!jars[host]) jars[host] = {};
    return jars[host]!;
  }

  private setJarCookies(host: string, values: Record<string, string>): void {
    const jar = this.jarFor(host);
    for (const [name, value] of Object.entries(values)) jar[name] = value;
  }

  private async persistJars(): Promise<void> {
    try {
      await this.storage.set(COOKIE_KEY, this.ensureJars());
    } catch (error) {
      console.warn("Z-Library: saving the session cookies failed", error);
    }
  }

  private async cookiesFor(host: string): Promise<Jar> {
    const jar: Jar = { ...this.ensureJars()[host] };
    if (host === this.baseHost()) {
      const sessionKey = await this.secrets.get(SECRET_SESSION_KEY);
      const sessionUser = await this.secrets.get(SECRET_SESSION_USER);
      if (sessionKey) jar.remix_userkey = sessionKey;
      if (sessionUser) jar.remix_userid = sessionUser;
    }
    return jar;
  }

  private async hasSessionCookie(): Promise<boolean> {
    const cookies = await this.cookiesFor(this.baseHost());
    return Boolean(cookies.remix_userkey);
  }

  private async clearSessionCookies(): Promise<void> {
    const jar = this.jarFor(this.baseHost());
    let changed = false;
    for (const name of ["remix_userkey", "remix_userid"]) {
      if (name in jar) {
        delete jar[name];
        changed = true;
      }
    }
    if (changed) await this.persistJars();
    await this.secrets.remove(SECRET_SESSION_KEY);
    await this.secrets.remove(SECRET_SESSION_USER);
  }

  private async absorbCookies(response: Response, host: string): Promise<void> {
    const bag = response.headers as Headers & { getSetCookie?: () => string[] };
    let sources: string[] = [];
    if (typeof bag.getSetCookie === "function") sources = bag.getSetCookie();
    if (sources.length === 0) {
      const combined = response.headers.get("set-cookie");
      if (combined) sources = [combined];
    }
    if (sources.length === 0) return;
    const jar = this.jarFor(host);
    let changed = false;
    for (const source of sources) {
      for (const cookie of parseSetCookieHeader(source)) {
        if (cookie.expired) {
          if (cookie.name in jar) {
            delete jar[cookie.name];
            changed = true;
          }
        } else if (jar[cookie.name] !== cookie.value) {
          jar[cookie.name] = cookie.value;
          changed = true;
        }
        try {
          if (cookie.name === "remix_userkey") {
            if (cookie.expired) await this.secrets.remove(SECRET_SESSION_KEY);
            else await this.secrets.set(SECRET_SESSION_KEY, cookie.value);
          } else if (cookie.name === "remix_userid") {
            if (cookie.expired) await this.secrets.remove(SECRET_SESSION_USER);
            else await this.secrets.set(SECRET_SESSION_USER, cookie.value);
          }
        } catch (error) {
          console.warn("Z-Library: saving a session credential failed", error);
        }
      }
    }
    if (changed) await this.persistJars();
  }

  private browserHeaders(): Record<string, string> {
    return {
      "user-agent": BROWSER_UA,
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
      "accept-language": "en-US,en;q=0.9",
      "sec-ch-ua": '"Google Chrome";v="159", "Not/A)Brand";v="8", "Chromium";v="159"',
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"macOS"',
      "sec-fetch-dest": "document",
      "sec-fetch-mode": "navigate",
      "sec-fetch-site": "none",
      "sec-fetch-user": "?1",
      "upgrade-insecure-requests": "1",
    };
  }

  /**
   * One logical request through DiamWall: a 307 sets `__diamwall`, a 503 page
   * carries the proof-of-work, and a 517 page names a `dwid` cookie. Each is
   * answered and replayed here without changing the caller’s request.
   */
  private async request(pathOrUrl: string, options: RequestOptions = {}): Promise<HttpResult> {
    const method = options.method ?? "GET";
    let url = new URL(pathOrUrl, `${this.baseUrl()}/`).toString();
    let solved = 0;
    for (let hop = 0; hop < 10; hop++) {
      const host = new URL(url).host;
      const cookies = await this.cookiesFor(host);
      const headers: Record<string, string> = {
        ...this.browserHeaders(),
        origin: "",
        ...options.headers,
      };
      const cookie = cookieString(cookies);
      if (cookie) headers.cookie = cookie;
      if (options.referer) headers.referer = options.referer;
      const response = await this.network.fetch(
        url,
        {
          method,
          headers,
          body: options.body,
          redirect: "manual",
          signal: options.signal,
        },
        { retry: "none" },
      );
      await this.absorbCookies(response, host);
      const status = response.status;
      if (status === 307 || status === 308) {
        const location = response.headers.get("location");
        if (location) {
          url = new URL(location, url).toString();
          continue;
        }
        return { status, url, headers: response.headers, text: await response.text() };
      }
      if (status === 503 || status === 513 || status === 517) {
        const text = await response.text();
        if (status === 503 && isChallengeHtml(text) && solved < 3) {
          const solution = solveChallenge(text);
          this.setJarCookies(host, { c_token: solution.token, c_time: String(solution.elapsedSeconds) });
          await this.persistJars();
          solved++;
          continue;
        }
        if ((status === 513 || status === 517) && solved < 3) {
          const dwid = accessPageDwid(text);
          if (dwid) {
            this.setJarCookies(host, { dwid, _dwa: "0" });
            await this.persistJars();
            solved++;
            continue;
          }
        }
        return { status, url, headers: response.headers, text };
      }
      const text = await response.text();
      if (isChallengeHtml(text) && solved < 3) {
        const solution = solveChallenge(text);
        this.setJarCookies(host, { c_token: solution.token, c_time: String(solution.elapsedSeconds) });
        await this.persistJars();
        solved++;
        continue;
      }
      return { status, url, headers: response.headers, text };
    }
    throw new ZlibError("challenge-failed", "Too many redirects or challenges from Z-Library");
  }

  private async profile(): Promise<{ loggedIn: boolean; name: string | null; dailyLimit: string | null }> {
    const base = this.baseUrl();
    const result = await this.request("/profile", { referer: `${base}/` });
    if (result.status >= 300 && result.status < 400) {
      const location = result.headers.get("location") ?? "";
      if (/\/login\b/i.test(location)) return { loggedIn: false, name: null, dailyLimit: null };
      if (location) {
        const next = await this.request(new URL(location, result.url).toString(), { referer: result.url });
        if (next.status === 200) return parseProfile(next.text);
      }
      return { loggedIn: false, name: null, dailyLimit: null };
    }
    if (result.status !== 200) {
      throw new ZlibError(
        result.status === 503 || result.status === 513 || result.status === 517 ? "challenge-failed" : "network",
        `Profile answered ${result.status}`,
      );
    }
    return parseProfile(result.text);
  }

  private async performLogin(email: string, password: string): Promise<void> {
    const base = this.baseUrl();
    const body = new URLSearchParams({
      email,
      password,
      site_mode: "books",
      submit: "true",
      action: "login",
      redirectUrl: "",
    }).toString();
    const result = await this.request("/login", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: base,
        referer: `${base}/login`,
      },
    });
    if (await this.hasSessionCookie()) return;
    if (result.status >= 200 && result.status < 400) {
      const message = parseLoginError(result.text);
      if (message) throw new ZlibError(loginErrorCode(message), message);
      throw new ZlibError("login-failed", "Z-Library did not set a session cookie");
    }
    throw new ZlibError(result.status === 503 ? "challenge-failed" : "login-failed", `Login answered ${result.status}`);
  }

  private rememberAccount(state: AccountState): AccountState {
    this.account = state;
    this.accountAt = Date.now();
    return { ...state };
  }

  /** Sign in with a Z-Library account and remember the session. */
  async login(email: string, password: string): Promise<AccountState> {
    const trimmed = email.trim();
    const config = this.readConfig();
    await this.writeConfig({ email: trimmed, site: config.site });
    await this.secrets.set(SECRET_PASSWORD, password);
    this.account = null;
    await this.clearSessionCookies();
    await this.request("/", { referer: `${this.baseUrl()}/` });
    await this.performLogin(trimmed, password);
    const info = await this.profile();
    if (!info.loggedIn) throw new ZlibError("login-failed", "Z-Library did not accept the new session");
    return this.rememberAccount({
      loggedIn: true,
      name: info.name,
      email: trimmed,
      dailyLimit: info.dailyLimit,
      site: config.site,
      error: null,
    });
  }

  async logout(): Promise<AccountState> {
    this.account = null;
    await this.clearSessionCookies();
    await this.secrets.remove(SECRET_PASSWORD);
    return this.describeAccount({ refresh: true });
  }

  /** The current account, signing back in with the stored credentials when the session expired. */
  async describeAccount(options: { refresh?: boolean } = {}): Promise<AccountState> {
    const config = this.readConfig();
    if (
      !options.refresh &&
      this.account &&
      this.account.site === config.site &&
      Date.now() - this.accountAt < ACCOUNT_FRESH_MS
    )
      return { ...this.account };
    const base: AccountState = {
      loggedIn: false,
      name: null,
      email: config.email,
      dailyLimit: null,
      site: config.site,
      error: null,
    };
    const [sessionKey, password] = await Promise.all([
      this.secrets.get(SECRET_SESSION_KEY),
      this.secrets.get(SECRET_PASSWORD),
    ]);
    const cookies = await this.cookiesFor(this.baseHost());
    const hasSession = Boolean(sessionKey || cookies.remix_userkey);
    if (!hasSession && !password) return this.rememberAccount(base);
    try {
      let info = await this.profile();
      if (!info.loggedIn && config.email && password) {
        await this.performLogin(config.email, password);
        info = await this.profile();
      }
      if (info.loggedIn)
        return this.rememberAccount({
          ...base,
          loggedIn: true,
          name: info.name,
          dailyLimit: info.dailyLimit,
        });
      return this.rememberAccount({ ...base, error: hasSession || password ? "session-expired" : null });
    } catch (error) {
      const code = errorCode(error);
      return this.rememberAccount({ ...base, error: code === "unknown" ? "network" : code });
    }
  }

  async ensureAuthenticated(): Promise<AccountState> {
    const state = await this.describeAccount();
    if (state.loggedIn) return state;
    throw new ZlibError(state.error ?? "not-configured", "Sign in to Z-Library first");
  }

  private loginRedirect(result: HttpResult): boolean {
    if (result.status < 300 || result.status >= 400) return false;
    const location = result.headers.get("location") ?? "";
    return /\/login\b/i.test(location);
  }

  async search(filters: SearchFilters, page = 1): Promise<{ books: ZlibBook[]; hasNext: boolean }> {
    await this.ensureAuthenticated();
    const path = buildSearchPath(filters, page);
    let result = await this.request(path, { referer: `${this.baseUrl()}/` });
    if (this.loginRedirect(result)) {
      this.account = null;
      await this.ensureAuthenticated();
      result = await this.request(path, { referer: `${this.baseUrl()}/` });
    }
    if (result.status !== 200)
      throw new ZlibError(
        result.status === 503 || result.status === 513 || result.status === 517 ? "challenge-failed" : "network",
        `Search answered ${result.status}`,
      );
    const parsed = parseSearchPage(result.text, page);
    return { books: filterBooks(parsed.books, filters), hasNext: parsed.hasNext };
  }

  private async openDownload(book: ZlibBook, signal?: AbortSignal): Promise<PluginNetworkStream> {
    const base = this.baseUrl();
    const cookies = await this.cookiesFor(this.baseHost());
    const headers: Record<string, string> = {
      ...this.browserHeaders(),
      accept: "*/*",
      origin: "",
      referer: `${base}/`,
    };
    const cookie = cookieString(cookies);
    if (cookie) headers.cookie = cookie;
    return this.network.openStream(
      new URL(book.download, `${base}/`).toString(),
      { headers, redirect: "follow", signal },
      { retry: "none" },
    );
  }

  private async readSnippet(streamId: string): Promise<string> {
    const decoder = new TextDecoder();
    let offset = 0;
    let text = "";
    try {
      while (offset < SNIPPET_BYTES) {
        const chunk: PluginNetworkChunk = await this.network.readStream(streamId, offset, 8192);
        const bytes = new Uint8Array(chunk.bytes);
        if (bytes.byteLength > 0) {
          offset += bytes.byteLength;
          text += decoder.decode(bytes, { stream: !chunk.done });
        }
        if (chunk.done) break;
      }
    } finally {
      await this.closeStream(streamId);
    }
    return text;
  }

  private async closeStream(id: string): Promise<void> {
    try {
      await this.network.closeStream(id);
    } catch (error) {
      console.warn("Z-Library: closing a download stream failed", error);
    }
  }

  private async releaseResource(id: string): Promise<void> {
    try {
      await this.resources.release(id);
    } catch (error) {
      console.warn("Z-Library: releasing a download resource failed", error);
    }
  }

  /** Stream one book file into the library, then add what the catalogue knows about it. */
  async download(book: ZlibBook, hooks: DownloadHooks = {}): Promise<DownloadOutcome> {
    await this.ensureAuthenticated();
    let stream = await this.openDownload(book, hooks.signal);
    for (let attempt = 0; ; attempt++) {
      const contentType = (streamHeader(stream.headers, "content-type") ?? "").toLowerCase();
      const looksLikePage = stream.status !== 200 || contentType.includes("text/html");
      if (!looksLikePage) break;
      const snippet = await this.readSnippet(stream.id);
      if (attempt >= 1)
        throw new ZlibError(classifyDownloadFailure(stream.status, snippet), "Download did not return a book file");
      this.account = null;
      if (isChallengeHtml(snippet) || stream.status === 503 || stream.status === 513 || stream.status === 517) {
        await this.request("/", { referer: `${this.baseUrl()}/` });
      } else {
        await this.ensureAuthenticated();
      }
      stream = await this.openDownload(book, hooks.signal);
    }

    const contentType = streamHeader(stream.headers, "content-type");
    const mimeType = contentType?.split(";")[0]?.trim() || mimeTypeForExtension(book.extension);
    const extension = book.extension || extensionForMime(contentType) || "bin";
    const disposition = parseContentDisposition(streamHeader(stream.headers, "content-disposition"));
    let filename = disposition ?? sanitizeFilename(`${book.title || book.id || "book"}.${extension}`);
    if (!/\.[a-z0-9]{1,6}$/i.test(filename)) filename = `${filename}.${extension}`;
    const lengthHeader = streamHeader(stream.headers, "content-length");
    const total = lengthHeader && /^\d+$/.test(lengthHeader.trim()) ? Number(lengthHeader) : null;

    let resource: Awaited<ReturnType<PluginContext["services"]["resources"]["create"]>>;
    try {
      resource = await this.resources.create({ name: filename, mimeType });
    } catch (error) {
      await this.closeStream(stream.id);
      throw error;
    }
    let offset = 0;
    try {
      while (true) {
        if (hooks.signal?.aborted) throw new ZlibError("cancelled", "Download cancelled");
        const chunk = await this.network.readStream(stream.id, offset, DOWNLOAD_CHUNK);
        const length = chunk.bytes.byteLength;
        if (length > 0) {
          await this.resources.append(resource.id, offset, chunk.bytes);
          offset += length;
          hooks.onProgress?.(offset, total);
        }
        if (chunk.done) break;
      }
      await this.resources.commit(resource.id);
      hooks.onImporting?.();
      let receipt: ImportReceipt;
      try {
        receipt = await this.library.commands!.books.importResource(resource.id);
      } catch (error) {
        throw new ZlibError(importErrorCode(error), "Importing the downloaded file failed");
      }
      let warnings = 0;
      if (receipt.status === "imported") {
        try {
          await this.enrich(receipt.book.id, book);
        } catch (error) {
          warnings++;
          console.warn("Z-Library: adding catalogue details failed", error);
        }
        if (book.coverUrl) {
          try {
            await this.attachCover(receipt.book.id, book.coverUrl);
          } catch (error) {
            warnings++;
            console.warn("Z-Library: adding the cover failed", error);
          }
        }
      }
      try {
        await this.rememberDownload(book, receipt.book.id);
      } catch (error) {
        warnings++;
        console.warn("Z-Library: remembering the downloaded book failed", error);
      }
      return { status: receipt.status, book: receipt.book, warnings };
    } finally {
      await this.closeStream(stream.id);
      await this.releaseResource(resource.id);
    }
  }

  private async enrich(bookId: string, book: ZlibBook): Promise<void> {
    const library = this.library;
    const record = await library.queries.books.getMetadata(bookId);
    if (!record) return;
    const current = new Map(record.fields.map((field) => [field.field, field.value]));
    const missing = (key: string) => {
      const value = current.get(key);
      return value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);
    };
    const fields: Record<string, unknown> = {};
    if (book.author && missing("authors")) fields.authors = [codePoints(book.author, 500)];
    if (book.publisher && missing("publisher")) fields.publisher = codePoints(book.publisher, 2000);
    if (/^\d{4}$/.test(book.year) && missing("published")) fields.published = book.year;
    const tag = languageTag(book.language);
    if (tag && missing("language")) fields.language = tag;
    const isbn = isbnOf(book.isbn);
    if (isbn && missing("identifiers")) fields.identifiers = [{ scheme: "isbn", value: isbn }];
    if (Object.keys(fields).length) await library.commands!.books.editFields(bookId, { fields });
  }

  /** The image bytes for a catalogue cover, cached for this activation. */
  async coverBytes(url: string): Promise<CoverImage> {
    const cached = this.coverCache.get(url);
    if (cached) return cached;
    const response = await this.network.fetch(
      url,
      { headers: { accept: "image/*", origin: "", referer: `${this.baseUrl()}/` } },
      { retry: "none" },
    );
    if (!response.ok) throw new ZlibError("download-failed", `Cover answered ${response.status}`);
    const mimeType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!mimeType.startsWith("image/")) throw new ZlibError("download-failed", "Cover was not an image");
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength === 0 || bytes.byteLength > 40 * 1024 * 1024)
      throw new ZlibError("download-failed", "Cover size is out of range");
    const cover = { bytes, mimeType };
    this.coverCache.set(url, cover);
    for (const stale of this.coverCache.keys()) {
      if (this.coverCache.size <= 40) break;
      this.coverCache.delete(stale);
    }
    return cover;
  }

  /** Seal a catalogue cover into a resource the host can render as an image. */
  async coverResource(url: string): Promise<{ id: string; mimeType: string }> {
    const cover = await this.coverBytes(url);
    const extension =
      cover.mimeType === "image/png"
        ? "png"
        : cover.mimeType === "image/webp"
          ? "webp"
          : cover.mimeType === "image/gif"
            ? "gif"
            : "jpg";
    const resource = await this.resources.create({ name: `cover.${extension}`, mimeType: cover.mimeType });
    try {
      await this.resources.append(resource.id, 0, cover.bytes);
      await this.resources.commit(resource.id);
      return { id: resource.id, mimeType: cover.mimeType };
    } catch (error) {
      await this.releaseResource(resource.id);
      throw error;
    }
  }

  private async attachCover(bookId: string, url: string): Promise<void> {
    const cover = await this.coverResource(url);
    try {
      await this.library.commands!.books.chooseCover(bookId, cover.id);
    } finally {
      await this.releaseResource(cover.id);
    }
  }

  private async rememberDownload(book: ZlibBook, bookId: string): Promise<void> {
    const stored = this.storage.get<Record<string, string>>(DOWNLOADS_KEY);
    const map: Record<string, string> = stored && typeof stored === "object" ? { ...stored } : {};
    for (const key of [book.id, book.download]) {
      if (!key) continue;
      delete map[key];
      map[key] = bookId;
    }
    const keys = Object.keys(map);
    for (const stale of keys.slice(0, Math.max(0, keys.length - 500))) delete map[stale];
    await this.storage.set(DOWNLOADS_KEY, map);
  }

  /** The library book a previous download of this catalogue entry made, if any. */
  downloadedBookId(book: Pick<ZlibBook, "id" | "download">): string | null {
    const stored = this.storage.get<Record<string, string>>(DOWNLOADS_KEY);
    if (!stored || typeof stored !== "object") return null;
    return stored[book.id] ?? stored[book.download] ?? null;
  }
}
