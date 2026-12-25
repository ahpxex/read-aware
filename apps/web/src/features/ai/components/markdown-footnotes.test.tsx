import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { renderToStaticMarkup } from "react-dom/server";
import { MARKDOWN_REPLY_CLASS, fragmentTargetId, isFragmentHref } from "../lib/markdown-fragment";
import { Markdown } from "./Markdown";

// Contract with the installed Streamdown: the ids it renders are what
// fragmentTargetId resolves to, and model-written HTML cannot claim bare ids
// or names. A Streamdown upgrade that changes id prefixing (2.6 dropped it, 2.8
// brought it back and prefixes footnotes once) fails here instead of silently
// breaking footnote jumps or reopening DOM clobbering.
test("model-written HTML ids and names are clobber-prefixed", () => {
  const markup = renderToStaticMarkup(
    <Markdown>{'Raw <a id="root" name="config" href="#x">link</a> <span id="app" name="settings">s</span>'}</Markdown>,
  );
  const { document } = new JSDOM(markup).window;
  expect(document.querySelector("#root, #app, [name='config'], [name='settings']")).toBeNull();
  expect(document.getElementById("user-content-root")).not.toBeNull();
  expect(document.getElementById("user-content-app")).not.toBeNull();
  expect(document.querySelector("[name='user-content-settings']")).not.toBeNull();
});

test("a model's link to an anchor elsewhere in its reply resolves to it", () => {
  for (const settled of [false, true]) {
    const markup = renderToStaticMarkup(
      <Markdown settled={settled}>{'See [below](#summary).\n\nText.\n\n<span id="summary">Summary</span>'}</Markdown>,
    );
    const { document } = new JSDOM(markup).window;
    const href = document.querySelector("a[href]")!.getAttribute("href")!;
    expect(document.getElementById(fragmentTargetId(href))?.textContent).toBe("Summary");
  }
});

test("every footnote citation and back-link in a rendered reply resolves to a target inside it", () => {
  const markup = renderToStaticMarkup(
    <Markdown>{"Claim[^1] and 中文[^注].\n\n[^1]: Source one.\n[^注]: 来源。"}</Markdown>,
  );
  const { document } = new JSDOM(markup).window;
  const reply = document.querySelector(`.${MARKDOWN_REPLY_CLASS}`);
  expect(reply).not.toBeNull();
  const hrefs = [...reply!.querySelectorAll("a[href]")]
    .map((link) => link.getAttribute("href")!)
    .filter(isFragmentHref);
  // Two citations and their two back-links.
  expect(hrefs).toHaveLength(4);
  for (const href of hrefs) {
    expect({ href, found: reply!.querySelector(`[id="${fragmentTargetId(href)}"]`) !== null }).toEqual({
      href,
      found: true,
    });
  }
});
