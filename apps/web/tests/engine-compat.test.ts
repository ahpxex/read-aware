/**
 * Semantic tests for `patchedDependencies` — dependency code the app ships to
 * iOS 16.0 WebKit, which cannot parse regex lookbehind (issue #41). Each test
 * imports the real patched module out of the installed dependency graph, so a
 * lost or reverted patch fails here.
 */
import { describe, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Streamdown } from "streamdown";

/** Resolve a package the way its installed consumer does. */
const through = (specifier: string, importer: string) => Bun.resolveSync(specifier, importer);
const streamdown = through("streamdown", new URL("./probe.ts", import.meta.url).pathname);

// remend dropped the lookbehind upstream in 1.4.0 (same rewrite as our former
// patch); these keep pinning the behavior the app relies on.
describe("remend (via streamdown)", () => {
  const remend = async () => (await import(through("remend", streamdown))).default as (input: string) => string;

  test("still escapes single tildes between word characters", async () => {
    const fix = await remend();
    expect(fix("a~b")).toBe("a\\~b");
    // Adjacent matches: the rewritten pattern consumes the preceding
    // character and must still find both tildes.
    expect(fix("a~b~c")).toBe("a\\~b\\~c");
    expect(fix("文字~x")).toBe("文字\\~x");
  });

  test("keeps untouched what the lookbehind version left alone", async () => {
    const fix = await remend();
    expect(fix("a~~b~~c")).toBe("a~~b~~c");
    expect(fix("~leading")).toBe("~leading");
    expect(fix("`code~x` a~b")).toBe("`code~x` a\\~b");
    expect(fix("plain text")).toBe("plain text");
  });
});

describe("streamdown", () => {
  test("a blank line after or before a tag stays inside its HTML block", async () => {
    const { parseMarkdownIntoBlocks } = (await import(streamdown)) as {
      parseMarkdownIntoBlocks: (markdown: string) => string[];
    };
    const html = "<div>\n\n<p>One</p>\n\ntext\n\n</div>";
    expect(parseMarkdownIntoBlocks(html).join("")).toBe(html);
    const markup = renderToStaticMarkup(createElement(Streamdown, { mode: "static" }, `${html}\n\nAfter`));
    const { document } = new JSDOM(markup).window;
    const block = document.querySelector("div > div");
    expect(block?.textContent).toContain("One");
    expect(block?.textContent).toContain("text");
    expect(block?.textContent).not.toContain("After");
  });
});

describe("mdast-util-gfm-autolink-literal (via streamdown)", () => {
  const modules = async () => {
    const gfm = through("mdast-util-gfm", streamdown);
    const { fromMarkdown } = await import(through("mdast-util-from-markdown", gfm));
    const { gfmAutolinkLiteralFromMarkdown } = await import(through("mdast-util-gfm-autolink-literal", gfm));
    const { gfmAutolinkLiteral } = await import(through("micromark-extension-gfm-autolink-literal", gfm));
    return { fromMarkdown, gfmAutolinkLiteralFromMarkdown, gfmAutolinkLiteral };
  };

  const linkUrls = async (text: string, micromark: boolean) => {
    const { fromMarkdown, gfmAutolinkLiteralFromMarkdown, gfmAutolinkLiteral } = await modules();
    const tree = fromMarkdown(text, {
      extensions: micromark ? [gfmAutolinkLiteral()] : [],
      mdastExtensions: [gfmAutolinkLiteralFromMarkdown()],
    });
    const urls: string[] = [];
    const walk = (node: {
      type: string;
      url?: string;
      children?: { type: string; url?: string; children?: never[] }[];
    }) => {
      if (node.type === "link" && node.url) urls.push(node.url);
      node.children?.forEach((child) => walk(child as never));
    };
    walk(tree as never);
    return urls;
  };

  // The transform pass is where the patched patterns run: it scans text the
  // micromark tokenizer did not already claim as autolinks. Every expectation
  // is what the unpatched 2.1.2 gives.
  test("an address starts only where the dropped lookbehinds let it", async () => {
    expect(await linkUrls("mail a@b.com please", false)).toEqual(["mailto:a@b.com"]);
    expect(await linkUrls("foo,a@b.com", false)).toEqual(["mailto:a@b.com"]);
    expect(await linkUrls("a@b.com;c@d.com", false)).toEqual(["mailto:a@b.com", "mailto:c@d.com"]);
    // A letter outside ASCII is not part of an address, so one can follow it.
    expect(await linkUrls("éa.b@x.com", false)).toEqual(["mailto:a.b@x.com"]);
    // A long run is one address, never its tail.
    expect(await linkUrls("-+a.b@x.com", false)).toEqual(["mailto:-+a.b@x.com"]);
    expect(await linkUrls("mailto:a@b.com xmpp:c@d.com/e", false)).toEqual(["mailto:a@b.com", "xmpp:c@d.com/e"]);
    // Behind a word the scheme is not one, and what follows it is an address.
    expect(await linkUrls("xmailto:a@b.com", false)).toEqual(["mailto:a@b.com"]);
    // Behind a letter a URL does not start.
    expect(await linkUrls("xhttps://a.b/c", false)).toEqual([]);
    expect(await linkUrls("(https://a.b/c)", false)).toEqual(["https://a.b/c"]);
  });

  test("production shape with the micromark extension is unchanged", async () => {
    expect(await linkUrls("mail a@b.com please", true)).toEqual(["mailto:a@b.com"]);
    expect(await linkUrls("a@b.com;c@d.com", true)).toEqual(["mailto:a@b.com", "mailto:c@d.com"]);
    expect(await linkUrls("x/a@b.com", true)).toEqual(["mailto:a@b.com"]);
    expect(await linkUrls("see www.example.com now", true)).toEqual(["http://www.example.com"]);
  });
});
