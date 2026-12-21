import { afterEach, expect, test } from "bun:test";
import { routedUrl, withOriginRoutes } from "./origin-routes";

const page = globalThis as { __understudyStandIns?: unknown; __readawareOriginRoutes?: unknown };

afterEach(() => {
  delete page.__understudyStandIns;
  delete page.__readawareOriginRoutes;
});

test("an isolated instance sends a routed origin's requests to the local server, path and query kept", () => {
  page.__understudyStandIns = {};
  page.__readawareOriginRoutes = { "https://openlibrary.org": "http://127.0.0.1:4100" };
  expect(routedUrl("https://openlibrary.org/search.json?title=Dune&limit=1")).toBe(
    "http://127.0.0.1:4100/search.json?title=Dune&limit=1",
  );
  // Other origins, a subdomain included, go out unchanged.
  expect(routedUrl("https://covers.openlibrary.org/b/id/1-L.jpg")).toBe("https://covers.openlibrary.org/b/id/1-L.jpg");
});

test("every other launch ignores the routes, even when a page defines them", () => {
  page.__readawareOriginRoutes = { "https://openlibrary.org": "http://127.0.0.1:4100" };
  expect(routedUrl("https://openlibrary.org/search.json")).toBe("https://openlibrary.org/search.json");
});

test("the routed transport requests the routed URL", async () => {
  page.__understudyStandIns = {};
  page.__readawareOriginRoutes = { "https://openlibrary.org": "http://127.0.0.1:4100" };
  const requested: string[] = [];
  const transport = withOriginRoutes((async (input: string | URL | Request) => {
    requested.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    return new Response("ok");
  }) as Parameters<typeof withOriginRoutes>[0]);
  await transport("https://openlibrary.org/works/OL1W.json");
  await transport(new URL("https://openlibrary.org/a"));
  await transport(new Request("https://openlibrary.org/b"));
  await transport("https://example.org/c");
  expect(requested).toEqual([
    "http://127.0.0.1:4100/works/OL1W.json",
    "http://127.0.0.1:4100/a",
    "http://127.0.0.1:4100/b",
    "https://example.org/c",
  ]);
});
