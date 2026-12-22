import { expect, test } from "bun:test";
import {
  intersectPluginOrigins,
  parsePluginNetworkAccess,
  pluginOriginCovered,
  pluginOriginsAllow,
  usesSubdomainOrigins,
} from "./plugin-network-access";

test("subdomain patterns are canonical, leftmost-label only, and below a real domain", () => {
  expect(
    parsePluginNetworkAccess({
      origins: [
        "https://*.us.archive.org",
        "https://*.us.archive.org/",
        "http://*.cdn.example.com:8080",
        "https://a.test",
      ],
    }),
  ).toEqual({ origins: ["https://*.us.archive.org", "http://*.cdn.example.com:8080", "https://a.test"] });
  for (const origin of [
    "https://*.test", // a single-label suffix reaches every host under a TLD
    "https://*.com",
    "https://*",
    "https://*.",
    "https://*.a..test",
    "https://*.a.test.",
    "https://**.a.test",
    "https://*a.test",
    "https://a*.b.test",
    "https://a.*.b.test",
    "https://*.*.b.test",
    "https://*.A.test", // not canonical
    "https://*.a.test:443", // default port is not canonical
    "https://*.a.test/path",
    "https://*.a.test?x",
    "https://*.a.test#x",
    "https://user@*.a.test",
    "ftp://*.a.test",
    "*://a.test",
    "https://*.1.2.3", // an IPv4 address
    "https://*.10.0.0.1",
    "https://*.a.0x1",
    "https://*.[::1]",
    "*.a.test",
  ]) {
    expect(() => parsePluginNetworkAccess({ origins: [origin] }), origin).toThrow(/networkAccess/);
  }
  expect(() => parsePluginNetworkAccess({ origins: ["*", "https://*.a.test"] })).toThrow(/networkAccess/);
  expect(usesSubdomainOrigins({ origins: ["https://a.test", "https://*.b.test"] })).toBe(true);
  expect(usesSubdomainOrigins({ origins: ["https://a.test", "*"] })).toBe(false);
  expect(usesSubdomainOrigins(undefined)).toBe(false);
});

test("coverage: a grant covers what it would allow, and nothing wider", () => {
  const granted = ["https://*.archive.org", "https://openlibrary.org"];
  expect(pluginOriginCovered(granted, "https://openlibrary.org")).toBe(true);
  expect(pluginOriginCovered(granted, "https://ia1.us.archive.org")).toBe(true);
  expect(pluginOriginCovered(granted, "https://*.us.archive.org")).toBe(true);
  expect(pluginOriginCovered(granted, "https://*.archive.org")).toBe(true);
  // The pattern excludes the apex, and an exact origin never covers its subdomains.
  expect(pluginOriginCovered(granted, "https://archive.org")).toBe(false);
  expect(pluginOriginCovered(["https://us.archive.org"], "https://*.us.archive.org")).toBe(false);
  // A narrower grant does not cover a wider pattern, nor another scheme or port.
  expect(pluginOriginCovered(["https://*.us.archive.org"], "https://*.archive.org")).toBe(false);
  expect(pluginOriginCovered(["https://*.us.archive.org"], "https://*.evilus.archive.org")).toBe(false);
  expect(pluginOriginCovered(granted, "http://*.archive.org")).toBe(false);
  expect(pluginOriginCovered(granted, "https://*.archive.org:8443")).toBe(false);
  expect(pluginOriginCovered(granted, "*")).toBe(false);
  expect(pluginOriginCovered(["*"], "https://*.archive.org")).toBe(true);
  expect(pluginOriginCovered(["*"], "*")).toBe(true);
  expect(pluginOriginCovered([], "https://a.test")).toBe(false);
});

test("allowing is by parsed origin, so case and default ports do not matter", () => {
  expect(pluginOriginsAllow(["https://*.a.test"], new URL("https://X.A.TEST:443/path"))).toBe(true);
  expect(pluginOriginsAllow(["https://a.test"], new URL("https://a.test:443/"))).toBe(true);
  expect(pluginOriginsAllow(["https://*.a.test"], new URL("https://a.test/"))).toBe(false);
  expect(pluginOriginsAllow([], new URL("https://a.test/"))).toBe(false);
});

test("intersection keeps exactly the destinations both grants allow", () => {
  expect(intersectPluginOrigins(["*"], ["https://*.a.test"])).toEqual(["https://*.a.test"]);
  expect(intersectPluginOrigins(["https://*.a.test"], ["*"])).toEqual(["https://*.a.test"]);
  expect(
    new Set(
      intersectPluginOrigins(
        ["https://*.a.test", "https://b.test", "https://c.test"],
        ["https://*.x.a.test", "https://y.a.test", "https://b.test", "https://a.test"],
      ),
    ),
  ).toEqual(new Set(["https://*.x.a.test", "https://y.a.test", "https://b.test"]));
  expect(intersectPluginOrigins(["https://*.a.test"], ["https://*.b.test", "http://x.a.test"])).toEqual([]);
  expect(intersectPluginOrigins(["https://a.test"], ["https://a.test"])).toEqual(["https://a.test"]);
});

test("a declaration is a list of at most 32 origins of at most 2048 characters", () => {
  const list = (length: number) => Array.from({ length }, (_, index) => `https://host${index}.test`);
  expect(parsePluginNetworkAccess(undefined)).toEqual({ origins: [] });
  expect(parsePluginNetworkAccess({ origins: [] })).toEqual({ origins: [] });
  expect(parsePluginNetworkAccess({ origins: ["*"] })).toEqual({ origins: ["*"] });
  expect(parsePluginNetworkAccess({ origins: list(32) }).origins).toHaveLength(32);
  expect(() => parsePluginNetworkAccess({ origins: list(33) })).toThrow("at most 32");
  for (const junk of [null, [], "https://a.test", { origins: "https://a.test" }, { origins: [4] }, {}])
    expect(() => parsePluginNetworkAccess(junk), JSON.stringify(junk)).toThrow(/networkAccess/);
  expect(() => parsePluginNetworkAccess({ origins: [], hosts: [] })).toThrow("must contain only origins");
  // The length check comes before the grammar's.
  expect(() => parsePluginNetworkAccess({ origins: ["x".repeat(2049)] })).toThrow("at most 32");
  expect(() => parsePluginNetworkAccess({ origins: ["x".repeat(2048)] })).toThrow("canonical origins");
});

test("an exact origin is scheme, host and port, and nothing more", () => {
  expect(parsePluginNetworkAccess({ origins: ["http://a.test:8080", "https://a.test/"] }).origins).toEqual([
    "http://a.test:8080",
    "https://a.test",
  ]);
  for (const origin of [
    "ftp://a.test",
    "https://user@a.test",
    "https://:secret@a.test",
    "https://a.test/path",
    "https://a.test?q",
    "https://a.test#top",
    "https://A.test",
    "https://a.test:443",
    "a.test",
    "",
  ])
    expect(() => parsePluginNetworkAccess({ origins: [origin] }), origin).toThrow("canonical origins");
});
