import { describe, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { wrapSectionHtml } from "./section-document";

/**
 * Section documents for plugin-served, plain-text and single-file HTML books
 * load in an iframe sandboxed with `allow-scripts allow-same-origin`, so the
 * document's own CSP is the only thing that keeps book script from running
 * (f5d05cd3). The regex sanitizer is a first pass, not the guarantee. The
 * runtime suite (tests/runtime/reader-section-csp-regressions.ts) loads
 * script that gets past the sanitizer in the reader and checks it never runs.
 */
function sectionCsp(html: string): Map<string, string[]> {
  const { document } = new JSDOM(html).window;
  const metas = [...document.head.querySelectorAll("meta[http-equiv]")].filter(
    (meta) => meta.getAttribute("http-equiv")?.toLowerCase() === "content-security-policy",
  );
  expect(metas).toHaveLength(1);
  // A meta CSP only governs what the parser meets after it.
  expect(document.head.firstElementChild?.getAttribute("charset")).toBe("utf-8");
  expect(document.head.children[1]).toBe(metas[0]!);
  const directives = new Map<string, string[]>();
  for (const directive of metas[0]!.getAttribute("content")!.split(";")) {
    const [name, ...sources] = directive.trim().split(/\s+/);
    if (name) directives.set(name.toLowerCase(), sources);
  }
  return directives;
}

describe("section document CSP", () => {
  test("defaults to nothing and never grants script", () => {
    const csp = sectionCsp(wrapSectionHtml("<p>Text</p>", "Title", "en", "p{margin:0}"));
    expect(csp.get("default-src")).toEqual(["'none'"]);
    // Any of these would re-open script (worker-src falls back to script-src).
    for (const name of ["script-src", "script-src-elem", "script-src-attr", "worker-src", "child-src"]) {
      expect(csp.has(name)).toBe(false);
    }
    for (const sources of csp.values()) {
      for (const loose of ["'unsafe-eval'", "'unsafe-hashes'", "'strict-dynamic'", "*"]) {
        expect(sources).not.toContain(loose);
      }
    }
    expect(csp.get("base-uri")).toEqual(["'none'"]);
    expect(csp.get("form-action")).toEqual(["'none'"]);
  });

  test("an untitled section in any language carries the same policy", () => {
    const titled = sectionCsp(wrapSectionHtml("<p>Text</p>", "Title", "en"));
    expect(sectionCsp(wrapSectionHtml("<p>Text</p>", undefined, "zh-Hans"))).toEqual(titled);
    expect(sectionCsp(wrapSectionHtml("<p>Text</p>", undefined, 'x" onload="1'))).toEqual(titled);
  });

  test("a title cannot break out ahead of the policy", () => {
    const html = wrapSectionHtml("<p>Text</p>", `</title><script>alert(1)</script>`, "en");
    const { document } = new JSDOM(html).window;
    expect(document.querySelectorAll("script")).toHaveLength(0);
    sectionCsp(html);
  });
});
