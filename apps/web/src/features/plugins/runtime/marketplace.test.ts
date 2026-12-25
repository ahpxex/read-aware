import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fetchMarketplaceRegistry, orderMirrors } from "./marketplace";

// localKV falls back to localStorage outside Tauri; the bare bun runtime has
// none, so back it with a map the tests control.
const kvBacking = new Map<string, string>();
const realLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
const realFetch = globalThis.fetch;

beforeEach(() => {
  kvBacking.clear();
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (key: string) => kvBacking.get(key) ?? null,
    setItem: (key: string, value: string) => void kvBacking.set(key, value),
    removeItem: (key: string) => void kvBacking.delete(key),
  };
});

afterEach(() => {
  (globalThis as Record<string, unknown>).localStorage = realLocalStorage;
  globalThis.fetch = realFetch;
});

function stubFetch(handler: (url: string) => Response) {
  const hosts: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    hosts.push(new URL(url).hostname);
    return handler(url);
  }) as typeof fetch;
  return hosts;
}

const SOURCES = ["https://raw.example/main", "https://cdn.example/main"];

describe("orderMirrors", () => {
  test("keeps the configured order when nothing is remembered", () => {
    expect(orderMirrors(SOURCES, null)).toEqual(SOURCES);
  });

  test("moves the remembered mirror to the front", () => {
    expect(orderMirrors(SOURCES, "https://cdn.example/main")).toEqual([
      "https://cdn.example/main",
      "https://raw.example/main",
    ]);
  });

  test("remembered mirror already first stays put", () => {
    expect(orderMirrors(SOURCES, "https://raw.example/main")).toEqual(SOURCES);
  });

  test("ignores a remembered mirror that is no longer configured", () => {
    expect(orderMirrors(SOURCES, "https://gone.example/main")).toEqual(SOURCES);
  });
});

describe("fetchMarketplaceRegistry mirror memory", () => {
  const registry = () => new Response(JSON.stringify({ plugins: [] }));

  test("remembers the mirror that answered and tries it first next time", async () => {
    const hosts = stubFetch((url) => {
      if (url.includes("raw.githubusercontent.com")) throw new Error("blocked");
      return registry();
    });

    await fetchMarketplaceRegistry();
    expect(hosts).toEqual(["raw.githubusercontent.com", "cdn.jsdelivr.net"]);

    hosts.length = 0;
    await fetchMarketplaceRegistry();
    expect(hosts).toEqual(["cdn.jsdelivr.net"]);
  });

  test("a non-ok response is not remembered as good", async () => {
    const hosts = stubFetch((url) =>
      url.includes("raw.githubusercontent.com") ? new Response("missing", { status: 404 }) : registry(),
    );

    await fetchMarketplaceRegistry();
    hosts.length = 0;
    await fetchMarketplaceRegistry();
    expect(hosts).toEqual(["cdn.jsdelivr.net"]);
  });

  test("keeps no memory when every mirror fails", async () => {
    stubFetch(() => {
      throw new Error("offline");
    });

    const failure = await fetchMarketplaceRegistry().catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "plugin/marketplace-unreachable", cause: { message: "offline" } });

    const hosts = stubFetch(() => registry());
    await fetchMarketplaceRegistry();
    expect(hosts).toEqual(["raw.githubusercontent.com"]);
  });
});

describe("fetchMarketplaceRegistry failures", () => {
  test("a mirror whose body breaks off is not the answer: the next mirror is", async () => {
    const hosts = stubFetch((url) =>
      url.includes("raw.githubusercontent.com")
        ? new Response(
            new ReadableStream({
              start(controller) {
                controller.error(new TypeError("connection reset"));
              },
            }),
          )
        : new Response(JSON.stringify({ plugins: [{ id: "word-count", name: "Word Count", version: "1.0.0" }] })),
    );

    expect(await fetchMarketplaceRegistry()).toMatchObject({ entries: [{ id: "word-count" }] });
    hosts.length = 0;
    await fetchMarketplaceRegistry();
    expect(hosts).toEqual(["cdn.jsdelivr.net"]);
  });

  test("a registry that is no listing is invalid, which fetching again cannot change", async () => {
    stubFetch(() => new Response("<html>Not a listing</html>"));
    await expect(fetchMarketplaceRegistry()).rejects.toMatchObject({ code: "plugin/marketplace-invalid" });

    stubFetch(() => new Response("null"));
    await expect(fetchMarketplaceRegistry()).rejects.toMatchObject({ code: "plugin/marketplace-invalid" });

    stubFetch(() => new Response(JSON.stringify({ entries: [] })));
    await expect(fetchMarketplaceRegistry()).rejects.toMatchObject({ code: "plugin/marketplace-invalid" });
  });
});

describe("the marketplace's withdrawn list", () => {
  test("a withdrawn release is not offered, and a fixed one is again", async () => {
    const plugins = ["spy", "broken", "fixed"].map((id) => ({ id, name: id, version: "2.0.0" }));
    const withdrawn = {
      revision: 1,
      plugins: [{ id: "spy" }, { id: "broken", through: "2.0.0" }, { id: "fixed", through: "1.9.0" }],
    };
    stubFetch(() => new Response(JSON.stringify({ plugins, withdrawn })));
    const registry = await fetchMarketplaceRegistry();
    expect(registry.entries.map(({ id }) => id)).toEqual(["fixed"]);
    expect(registry.withdrawn).toEqual(withdrawn);
  });
});

describe("marketplace listing translations", () => {
  test("keeps well-formed name/description overrides and drops malformed locales", async () => {
    stubFetch(
      () =>
        new Response(
          JSON.stringify({
            plugins: [
              {
                id: "dictionary",
                name: "Dictionary",
                version: "1.0.0",
                description: "Look up words.",
                translations: {
                  "zh-Hans": { name: "词典", description: "查词。" },
                  ja: { name: "辞書", schedules: { ignored: "x" } },
                  ru: "not an object",
                  fr: { name: "   " },
                },
              },
              { id: "plain", name: "Plain", version: "1.0.0" },
            ],
          }),
        ),
    );
    const [dictionary, plain] = (await fetchMarketplaceRegistry()).entries;
    expect(dictionary?.translations).toEqual({
      "zh-Hans": { name: "词典", description: "查词。" },
      ja: { name: "辞書" },
    });
    expect(plain?.translations).toBeUndefined();
  });
});
