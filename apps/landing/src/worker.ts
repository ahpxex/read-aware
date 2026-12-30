import { localeFromPathname } from "./lib/i18n";
import { parseRegistry, pluginText, type PluginListing } from "./lib/marketplace";
import { REGISTRY_PATH, REGISTRY_SOURCE } from "./lib/marketplace-registry";
import { DOWNLOAD_ASSETS, EVENT_PATH, SITE_ORIGIN, validateEvent } from "./lib/site-events";

type Env = {
  ASSETS: { fetch(request: Request): Promise<Response> };
  SITE_ANALYTICS: {
    writeDataPoint(point: { indexes: string[]; blobs: string[]; doubles: number[] }): void;
  };
};
const pageCache = new WeakMap<Env["ASSETS"], Promise<Set<string>>>();
function publicPages(request: Request, assets: Env["ASSETS"]): Promise<Set<string>> {
  let cached = pageCache.get(assets);
  if (!cached) {
    cached = (async () => {
      const response = await assets.fetch(new Request(new URL("/search-manifest.json", request.url)));
      if (!response.ok) throw new Error("Missing search manifest");
      const manifest = (await response.json()) as {
        version: number;
        pages: { url: string }[];
      };
      if (manifest.version !== 1 || !manifest.pages.length) throw new Error("Invalid search manifest");
      return new Set(
        manifest.pages.map((page) => {
          const url = new URL(page.url);
          if (url.origin !== SITE_ORIGIN || url.search || url.hash || url.pathname.startsWith("/sync/"))
            throw new Error("Invalid page");
          return url.pathname;
        }),
      );
    })();
    pageCache.set(assets, cached);
    void cached.catch(() => pageCache.delete(assets));
  }
  return cached;
}
const headers = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};
const reply = (status: number) => new Response(null, { status, headers });

async function boundedJson(request: Request): Promise<unknown> {
  if (!request.body) throw new Error("Missing body");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1024) throw new Error("Body too large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

/** `/plugins/<id>`, in any of the site's languages. */
const PLUGIN_PAGE = /^((?:\/(?:zh|zh-hant|ja|fr|de|ru|es|ko|pt-br|it|tr))?\/plugins)\/([a-z0-9][a-z0-9-]{0,63})\/?$/;
const REGISTRY_TTL_SECONDS = 600;

/** The marketplace's registry; Cloudflare keeps an answer for ten minutes. */
const fetchRegistry = () =>
  fetch(REGISTRY_SOURCE, {
    cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": REGISTRY_TTL_SECONDS, "300-599": 0 } },
  } as RequestInit);

async function registryResponse(): Promise<Response> {
  let source: Response;
  try {
    source = await fetchRegistry();
  } catch (error) {
    console.warn("the marketplace registry could not be reached", error);
    return reply(502);
  }
  if (!source.ok) return reply(502);
  return new Response(source.body, {
    headers: {
      "content-type": "application/json",
      "cache-control": `public, max-age=${REGISTRY_TTL_SECONDS}`,
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff",
    },
  });
}

/**
 * One plugin's page: the marketplace page's document with the plugin's own
 * title, description and address, so a link shows what it leads to before any
 * script runs. The page then renders itself in the browser.
 */
async function pluginPage(request: Request, assets: Env["ASSETS"], section: string, id: string): Promise<Response> {
  const url = new URL(request.url);
  if (!url.pathname.endsWith("/")) return Response.redirect(`${url.origin}${url.pathname}/${url.search}`, 308);
  const page = await assets.fetch(new Request(new URL(`${section}/`, url)));
  if (!page.ok) return page;
  let plugins: PluginListing[] | null = null;
  try {
    plugins = parseRegistry(await (await fetchRegistry()).json());
  } catch (error) {
    // Unreadable is not "no such plugin": the page says so and tries again itself.
    console.warn("the marketplace registry could not be read", error);
  }
  const plugin = plugins?.find((entry) => entry.id === id);
  const shown = plugin ? pluginText(plugin, localeFromPathname(url.pathname)) : null;
  const address = `${SITE_ORIGIN}${section}/${id}/`;
  const content = (value: string) => ({
    element(element: { setAttribute(name: string, value: string): unknown }) {
      element.setAttribute("content", value);
    },
  });
  let rewriter = new HTMLRewriter()
    .on("#root", {
      element(element) {
        element.setAttribute("data-client-render", "");
        element.setInnerContent("");
        if (shown) {
          element.append('<main class="mx-auto max-w-3xl px-6"><h1>', { html: true });
          element.append(shown.name);
          element.append("</h1><p>", { html: true });
          element.append(shown.description);
          element.append("</p></main>", { html: true });
        }
      },
    })
    // The languages of this page are not those of the marketplace page.
    .on("link[hreflang]", { element: (element) => void element.remove() })
    .on('link[rel="canonical"]', { element: (element) => void element.setAttribute("href", address) })
    .on('meta[property="og:url"]', content(address));
  if (shown) {
    const title = `${shown.name} — ReadAware`;
    rewriter = rewriter
      .on("head title", { element: (element) => void element.setInnerContent(title) })
      .on('meta[property="og:title"], meta[name="twitter:title"]', content(title))
      .on(
        'meta[name="description"], meta[property="og:description"], meta[name="twitter:description"]',
        content(shown.description),
      );
  } else {
    rewriter = rewriter.on("head", {
      element: (element) => void element.append('<meta name="robots" content="noindex" />', { html: true }),
    });
  }
  const rewritten = rewriter.transform(page);
  return new Response(rewritten.body, {
    status: plugins && !plugin ? 404 : 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": `public, max-age=${plugin ? REGISTRY_TTL_SECONDS : 0}`,
      "referrer-policy": "strict-origin-when-cross-origin",
      "x-content-type-options": "nosniff",
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === REGISTRY_PATH) return registryResponse();
    const pluginPath = PLUGIN_PAGE.exec(pathname);
    if (pluginPath) return pluginPage(request, env.ASSETS, pluginPath[1]!, pluginPath[2]!);
    if (pathname !== EVENT_PATH) return env.ASSETS.fetch(request);
    if (request.method !== "POST")
      return new Response(null, {
        status: 405,
        headers: { ...headers, allow: "POST" },
      });
    if (request.headers.get("origin") !== SITE_ORIGIN) return reply(403);
    if (request.headers.get("dnt") === "1" || request.headers.get("sec-gpc") === "1") return reply(204);
    if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return reply(415);
    let event: unknown;
    try {
      event = await boundedJson(request);
    } catch {
      return reply(400);
    }
    let pages: Set<string>;
    try {
      pages = await publicPages(request, env.ASSETS);
    } catch {
      return reply(503);
    }
    if (!validateEvent(event, pages)) return reply(400);
    const platform = DOWNLOAD_ASSETS.find((asset) => asset.asset === event.asset)?.platform ?? "";
    try {
      env.SITE_ANALYTICS.writeDataPoint({
        indexes: [event.source],
        blobs: ["v1", event.event, event.source, event.landing, event.page, platform, event.asset, event.release],
        doubles: [1],
      });
    } catch {
      // Do not log request headers/body: analytics must not collect identifiers.
      return reply(503);
    }
    return reply(204);
  },
};
