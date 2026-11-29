/**
 * The plugin network grant grammar (`manifest.networkAccess.origins`), shared by
 * the host's manifest validation, its per-hop authorization, update consent and
 * service-call intersection, and by the landing site's manifest preview.
 *
 * An entry is one of:
 * - `"*"`, alone: every HTTP(S) destination;
 * - an exact canonical origin, `https://api.example.com` (scheme, host, port);
 * - a subdomain pattern (Network 2.3), `https://*.cdn.example.com`: the same
 *   scheme and port on any host strictly below the suffix — `a.cdn.example.com`
 *   and `a.b.cdn.example.com`, never `cdn.example.com` itself, which needs its
 *   own entry. The wildcard is only ever the whole leftmost label, and the
 *   suffix is a domain of at least two labels, never an IP address.
 *
 * There is no public-suffix list: a pattern under a registry suffix such as
 * `*.co.uk` is no wider than the `"*"` a plugin may already ask for, and the
 * install consent names it.
 */

export type PluginOriginPattern =
  | { kind: "any" }
  | { kind: "origin"; origin: string }
  | { kind: "subdomains"; protocol: string; suffix: string; port: string };

export const PLUGIN_NETWORK_MAX_ORIGINS = 32;

const SUBDOMAIN_PREFIX = /^(https?):\/\/\*\./;

/** `value` parsed as a canonical HTTP(S) origin with an optional trailing slash, or null. */
function canonicalOrigin(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    ![url.origin, `${url.origin}/`].includes(value)
  ) {
    return null;
  }
  return url;
}

/** A DNS name the URL parser did not read as an IP address, without empty labels. */
function isDomainSuffix(hostname: string): boolean {
  const labels = hostname.split(".");
  return (
    labels.length >= 2 &&
    labels.every(Boolean) &&
    !hostname.startsWith("[") &&
    // WHATWG parses a host whose last label is numeric as IPv4 (or rejects it).
    !/^(0x[\da-f]*|\d+)$/i.test(labels[labels.length - 1]!)
  );
}

/** One entry; throws for anything outside the grammar. */
export function parsePluginOriginPattern(value: string): PluginOriginPattern {
  if (value === "*") return { kind: "any" };
  const wildcard = SUBDOMAIN_PREFIX.exec(value);
  if (wildcard) {
    // Strip the wildcard label here: how URL parsers treat `*` in a host
    // differs across the engines this grammar runs in.
    const rest = `${wildcard[1]}://${value.slice(wildcard[0].length)}`;
    const url = rest.includes("*") ? null : canonicalOrigin(rest);
    if (!url || !isDomainSuffix(url.hostname)) {
      throw new Error("networkAccess subdomain patterns need the form scheme://*.domain.tld[:port]");
    }
    return { kind: "subdomains", protocol: url.protocol, suffix: url.hostname, port: url.port };
  }
  const url = value.includes("*") ? null : canonicalOrigin(value);
  if (!url) throw new Error("networkAccess requires canonical origins without paths, queries or fragments");
  return { kind: "origin", origin: url.origin };
}

function formatPattern(pattern: PluginOriginPattern): string {
  if (pattern.kind === "any") return "*";
  if (pattern.kind === "origin") return pattern.origin;
  return `${pattern.protocol}//*.${pattern.suffix}${pattern.port ? `:${pattern.port}` : ""}`;
}

/** A whole `networkAccess` declaration, normalized; throws when malformed. Absent means none. */
export function parsePluginNetworkAccess(raw: unknown): { origins: string[] } {
  if (raw === undefined) return { origins: [] };
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some((key) => key !== "origins")) {
    throw new Error("networkAccess must contain only origins");
  }
  const origins = (raw as { origins?: unknown }).origins;
  if (
    !Array.isArray(origins) ||
    origins.length > PLUGIN_NETWORK_MAX_ORIGINS ||
    origins.some((origin) => typeof origin !== "string" || origin.length > 2048)
  ) {
    throw new Error(`networkAccess.origins must contain at most ${PLUGIN_NETWORK_MAX_ORIGINS} HTTP(S) origins`);
  }
  if (origins.length === 1 && origins[0] === "*") return { origins: ["*"] };
  return {
    origins: [
      ...new Set(
        origins.map((origin: string) => {
          const pattern = parsePluginOriginPattern(origin);
          if (pattern.kind === "any") throw new Error('networkAccess allows "*" only as its sole entry');
          return formatPattern(pattern);
        }),
      ),
    ],
  };
}

/** Whether a grant uses Network 2.3 subdomain patterns, which older hosts reject. */
export function usesSubdomainOrigins(access: { origins: readonly string[] } | undefined): boolean {
  return (access?.origins ?? []).some((origin) => SUBDOMAIN_PREFIX.test(origin));
}

function patternAllows(pattern: PluginOriginPattern, url: URL): boolean {
  if (pattern.kind === "any") return true;
  if (pattern.kind === "origin") return url.origin === pattern.origin;
  return url.protocol === pattern.protocol && url.port === pattern.port && url.hostname.endsWith(`.${pattern.suffix}`);
}

/** Whether a parsed URL's origin is one of the granted destinations. */
export function pluginOriginsAllow(origins: readonly string[], url: URL): boolean {
  return origins.some((origin) => patternAllows(parsePluginOriginPattern(origin), url));
}

/** Whether every destination `requested` allows is one `granted` already allows. */
export function pluginOriginCovered(granted: readonly string[], requested: string): boolean {
  const wanted = parsePluginOriginPattern(requested);
  return granted.some((entry) => {
    const held = parsePluginOriginPattern(entry);
    if (held.kind === "any") return true;
    if (wanted.kind === "any") return false;
    if (wanted.kind === "origin") return patternAllows(held, new URL(wanted.origin));
    return (
      held.kind === "subdomains" &&
      held.protocol === wanted.protocol &&
      held.port === wanted.port &&
      (wanted.suffix === held.suffix || wanted.suffix.endsWith(`.${held.suffix}`))
    );
  });
}

/**
 * The destinations both grants allow. Two entries either nest or are disjoint,
 * so the intersection is every entry of one side that the other side covers.
 */
export function intersectPluginOrigins(a: readonly string[], b: readonly string[]): string[] {
  if (a.includes("*")) return [...b];
  if (b.includes("*")) return [...a];
  return [
    ...new Set([
      ...a.filter((origin) => pluginOriginCovered(b, origin)),
      ...b.filter((origin) => pluginOriginCovered(a, origin)),
    ]),
  ];
}
