/**
 * Hash routing for the viewer (a local tool: no server routes, links survive
 * reloads). A route is a path plus query parameters: `#/traces?state=todo`.
 */
import { useSyncExternalStore } from "react";

export interface Route {
  path: string;
  params: URLSearchParams;
}

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#/, "") || "/";
  const queryAt = raw.indexOf("?");
  const path = queryAt < 0 ? raw : raw.slice(0, queryAt);
  return { path: path || "/", params: new URLSearchParams(queryAt < 0 ? "" : raw.slice(queryAt + 1)) };
}

export function hrefOf(path: string, params?: URLSearchParams): string {
  const query = params?.toString();
  return `#${path}${query ? `?${query}` : ""}`;
}

/** Replace keeps the step out of history: filter tweaks and resume redirects, not trace-to-trace moves. */
export function navigate(path: string, params?: URLSearchParams, options: { replace?: boolean } = {}): void {
  const href = hrefOf(path, params);
  if (href === location.hash) return;
  if (options.replace) {
    history.replaceState(null, "", href);
    // replaceState does not fire hashchange; tell subscribers ourselves.
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } else location.hash = href;
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => location.hash);
  // Parsing is cheap; components compare params by value, not identity.
  return parseHash(hash);
}
