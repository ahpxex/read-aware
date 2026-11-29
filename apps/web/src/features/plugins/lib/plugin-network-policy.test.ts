import { expect, test } from "bun:test";
import { authorizePluginNetworkUrl } from "./plugin-network-policy";

const allowed = (origins: string[], url: string) => {
  try {
    authorizePluginNetworkUrl(origins, url);
    return true;
  } catch {
    return false;
  }
};

test("a subdomain pattern allows hosts strictly below its suffix, on its scheme and port only", () => {
  const origins = ["https://*.us.archive.org"];
  expect(allowed(origins, "https://ia800505.us.archive.org/view_archive.php?x=1")).toBe(true);
  expect(allowed(origins, "https://a.b.us.archive.org/")).toBe(true);
  expect(allowed(origins, "https://IA800505.US.archive.org/")).toBe(true);
  // The apex is not below itself, and a label that merely ends the same way is another domain.
  expect(allowed(origins, "https://us.archive.org/")).toBe(false);
  expect(allowed(origins, "https://evilus.archive.org/")).toBe(false);
  expect(allowed(origins, "https://archive.org/")).toBe(false);
  expect(allowed(origins, "https://ia800505.us.archive.org.evil.test/")).toBe(false);
  expect(allowed(origins, "http://ia800505.us.archive.org/")).toBe(false);
  expect(allowed(origins, "https://ia800505.us.archive.org:8443/")).toBe(false);
  expect(allowed(origins, "https://user:pass@ia800505.us.archive.org/")).toBe(false);
  const ported = ["http://*.a.test:8080"];
  expect(allowed(ported, "http://x.a.test:8080/")).toBe(true);
  expect(allowed(ported, "http://x.a.test/")).toBe(false);
  // Exact origins keep their meaning beside a pattern.
  expect(allowed(["https://a.test", "https://*.b.test"], "https://a.test/x")).toBe(true);
  expect(allowed(["https://a.test", "https://*.b.test"], "https://x.a.test/")).toBe(false);
});
