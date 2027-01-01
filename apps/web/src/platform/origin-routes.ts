/**
 * Public origins an isolated Understudy instance (the desktop e2e tests)
 * reaches on a local server instead.
 *
 * What talks to one fixed service, such as the Open Library plugin or a web
 * search provider, has no setting that could point it at a test server, and an
 * isolated instance must never reach the real service. So a test that drives it
 * names the origins to replace: it sets `window.__readawareOriginRoutes` to a map from
 * the public origin to a local one (`{ "https://openlibrary.org":
 * "http://127.0.0.1:4100" }`). Only a page Understudy runs as an isolated
 * instance reads it, the page with `window.__understudyStandIns`, as in
 * `native-dialog.ts`; every other launch sends every URL unchanged.
 *
 * Routing applies to the transport, after a plugin's network grant has
 * approved the public URL, so the grant is still what decides.
 */
import type { fetch as nativeFetch } from "@tauri-apps/plugin-http";

import { isIsolatedInstance } from "./environment";

type Routes = Readonly<Record<string, string>>;

function routes(): Routes | undefined {
  if (!isIsolatedInstance()) return undefined;
  const map = (globalThis as { __readawareOriginRoutes?: unknown }).__readawareOriginRoutes;
  return map && typeof map === "object" ? (map as Routes) : undefined;
}

/** The URL this instance requests for `url`: on its routed origin, or `url` itself. */
export function routedUrl(url: string): string {
  const map = routes();
  if (!map) return url;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // Not a URL: unrouted, so the transport reports it as it would anyway.
    return url;
  }
  const target = map[parsed.origin];
  if (typeof target !== "string") return url;
  const routed = new URL(target);
  routed.pathname = parsed.pathname;
  routed.search = parsed.search;
  routed.hash = parsed.hash;
  return routed.href;
}

/** `transport` with each request's URL routed as `routedUrl` says. */
export function withOriginRoutes(transport: typeof nativeFetch): typeof nativeFetch {
  return (input, init) => {
    if (typeof input === "string") return transport(routedUrl(input), init);
    if (input instanceof URL) return transport(new URL(routedUrl(input.href)), init);
    const url = routedUrl(input.url);
    return transport(url === input.url ? input : new Request(url, input), init);
  };
}
