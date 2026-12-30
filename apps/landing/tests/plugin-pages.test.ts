/** A plugin's page as the Worker answers it, over the built marketplace page. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { parseRegistry, pluginText } from "@/lib/marketplace";
import worker from "@/worker";

const dist = new URL("../dist/", import.meta.url);
const registry = {
  plugins: [
    {
      id: "word-count",
      name: "Word Count",
      version: "1.2.0",
      author: "kestrel",
      description: "Counts <b>words</b>.",
      translations: { "zh-Hans": { name: "字数统计", description: "统计字数。" } },
    },
    { id: "spy", name: "Spy", version: "1.0.0", description: "Withdrawn." },
    { id: "fixed", name: "Fixed", version: "2.0.0", description: "Fixed since." },
  ],
  withdrawn: { revision: 1, plugins: [{ id: "spy" }, { id: "fixed", through: "1.9.0" }] },
};

const realFetch = globalThis.fetch;
let answer: () => Response;
beforeEach(() => {
  answer = () => Response.json(registry);
  globalThis.fetch = (async () => answer()) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const env = {
  ASSETS: {
    async fetch(request: Request) {
      const file = Bun.file(new URL(`${new URL(request.url).pathname.slice(1)}index.html`, dist));
      return (await file.exists()) ? new Response(file) : new Response("missing", { status: 404 });
    },
  },
  SITE_ANALYTICS: { writeDataPoint() {} },
};
const get = (path: string) => worker.fetch(new Request(`https://readaware.app${path}`), env);

test("withdrawn plugins are not listed, and names follow the page's language", () => {
  const plugins = parseRegistry(registry);
  expect(plugins.map(({ id }) => id)).toEqual(["word-count", "fixed"]);
  expect(pluginText(plugins[0]!, "zh").name).toBe("字数统计");
  expect(pluginText(plugins[0]!, "ja").name).toBe("Word Count");
});

test("a plugin's page carries its own title, description and address before any script runs", async () => {
  const response = await get("/plugins/word-count/");
  const html = await response.text();
  expect(response.status).toBe(200);
  expect(html).toContain("<title>Word Count — ReadAware</title>");
  expect(html).toContain('<link rel="canonical" href="https://readaware.app/plugins/word-count/"');
  expect(html).toContain("data-client-render");
  // The registry is other people's text: it never becomes markup.
  expect(html).toContain("Counts &lt;b&gt;words&lt;/b&gt;.");
  expect(html).not.toContain("hreflang");

  const chinese = await (await get("/zh/plugins/word-count/")).text();
  expect(chinese).toContain("<title>字数统计 — ReadAware</title>");
  expect(chinese).toContain('href="https://readaware.app/zh/plugins/word-count/"');
});

test("an unknown or withdrawn plugin is not found; a registry that cannot be read is not that", async () => {
  expect((await get("/plugins/spy/")).status).toBe(404);
  expect((await get("/plugins/nothing/")).status).toBe(404);
  answer = () => new Response("down", { status: 503 });
  const unread = await get("/plugins/word-count/");
  expect(unread.status).toBe(200);
  expect(await unread.text()).toContain('name="robots" content="noindex"');
  expect((await get("/plugins/registry.json")).status).toBe(502);
});

test("the bare address leads to the served one, and other pages stay assets", async () => {
  const bare = await get("/plugins/word-count");
  expect(bare.status).toBe(308);
  expect(bare.headers.get("location")).toBe("https://readaware.app/plugins/word-count/");
  expect((await get("/plugins/")).status).toBe(200);
  expect(await (await get("/docs/plugins/develop/")).text()).not.toContain("data-client-render");
});

test("phones hand a plugin's link, in every language, to the app and keep the rest on the site", async () => {
  const file = await Bun.file(new URL(".well-known/apple-app-site-association", dist)).json();
  const [{ appIDs, components }] = file.applinks.details;
  expect(appIDs).toEqual(["L7GVXT64TV.com.readaware.app"]);
  const paths = components
    .filter((entry: { exclude?: boolean }) => !entry.exclude)
    .map((entry: { "/": string }) => entry["/"]);
  expect(paths).toEqual(
    ["", "/zh", "/zh-hant", "/ja", "/fr", "/de", "/ru", "/es", "/ko", "/pt-br", "/it", "/tr"].map(
      (prefix) => `${prefix}/plugins/?*`,
    ),
  );
});
