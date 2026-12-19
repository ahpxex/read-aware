import { afterAll, expect, test } from "bun:test";
import { JSDOM } from "jsdom";

// DOMPurify binds to the window it finds when it loads, as it does in the viewer.
const dom = new JSDOM("<!doctype html><body></body>", { url: "http://localhost" });
const saved = (["window", "document"] as const).map(
  (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
);
Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: dom.window });
Object.defineProperty(globalThis, "document", { configurable: true, writable: true, value: dom.window.document });
const { renderMarkdown } = await import("./markdown");
afterAll(() => {
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  dom.window.close();
});

function rendered(markdown: string): HTMLElement {
  const host = dom.window.document.createElement("div");
  host.innerHTML = renderMarkdown(markdown, "_empty_");
  return host;
}

// Answers quote fixture text, and fixture books are third-party files: a
// book's HTML payload must not reach the viewer's DOM through an answer.
test("an answer quoting a book's HTML payload renders without scripts or handlers", () => {
  const host = rendered(
    [
      "The book says:",
      "",
      '<img src="x" onerror="globalThis.pwned = true">',
      "",
      "<script>globalThis.pwned = true</script>",
      "",
      '<a href="javascript:alert(1)" onclick="alert(1)">a link</a>',
      "",
      '<svg><g onload="alert(1)"></g></svg>',
    ].join("\n"),
  );
  expect(host.querySelectorAll("script")).toHaveLength(0);
  for (const element of host.querySelectorAll("*")) {
    for (const attribute of element.getAttributeNames()) expect(attribute.startsWith("on")).toBe(false);
    expect(element.getAttribute("href") ?? "").not.toContain("javascript:");
  }
  // The answer itself still renders.
  expect(host.textContent).toContain("The book says:");
  expect(host.querySelector("img")?.getAttribute("src")).toBe("x");
});

test("ordinary markdown keeps its structure, and an empty answer shows the placeholder", () => {
  const host = rendered("# Title\n\n- **one**\n- `two`");
  expect(host.querySelector("h1")?.textContent).toBe("Title");
  expect(host.querySelectorAll("li")).toHaveLength(2);
  expect(rendered("").querySelector("em")?.textContent).toBe("empty");
});
