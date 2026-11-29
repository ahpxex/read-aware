import { expect, test } from "bun:test";
import { lookUp, lookUpCover } from "../src/index";
import {
  coverIdOf,
  coverUrl,
  editionFields,
  publicationDate,
  searchMatch,
  workDescription,
  workFields,
} from "../src/open-library";

// Trimmed from live responses (2026-11-24).
const EDITION = {
  "ISBN:9780441172719": {
    key: "/books/OL59726263M",
    title: "Dune",
    number_of_pages: 896,
    publishers: [{ name: "Ace" }],
    publish_date: "2020",
    subjects: [
      { name: "Science fiction" },
      { name: "nyt:mass-market-monthly=2021-11-07" },
      { name: "New York Times bestseller" },
      { name: "Fiction" },
      { name: "science fiction" },
    ],
  },
};
const SEARCH = {
  docs: [
    {
      key: "/works/OL893414W",
      title: "Dune",
      author_name: ["Frank Herbert"],
      first_publish_year: 1965,
      number_of_pages_median: 604,
      ratings_average: 4.3096776,
      ratings_count: 465,
    },
  ],
};
const WORK = {
  description:
    "Set on the desert planet Arrakis, Dune is the story of the boy Paul Atreides.\n----------\nContains:\n- [Dune](https://openlibrary.org/works/x)",
};

test("an edition gives its publisher, date, pages, subjects and page; bookkeeping subjects are dropped", () => {
  expect(editionFields(EDITION, "9780441172719")).toEqual({
    editionKey: "/books/OL59726263M",
    fields: {
      publisher: "Ace",
      published: "2020",
      subjects: ["Science fiction", "Fiction"],
      "open-library.pages": 896,
      "open-library.url": "https://openlibrary.org/books/OL59726263M",
    },
  });
  expect(editionFields({}, "9780441172719")).toBeNull();
});

test("a search result counts only when it is this book", () => {
  const dune = { title: "Dune", authors: ["Frank Herbert"], identifiers: [] };
  expect(searchMatch(SEARCH, dune)).toBe(SEARCH.docs[0]!);
  expect(searchMatch(SEARCH, { ...dune, title: "Dune Messiah" })).toBeNull();
  expect(searchMatch(SEARCH, { ...dune, title: "Dune (Dune Chronicles, Book 1)" })).toBe(SEARCH.docs[0]!);
  // A one-word title does not reach into a longer one.
  const messiah = { docs: [{ ...SEARCH.docs[0]!, title: "Dune Messiah" }] };
  expect(searchMatch(messiah, dune)).toBeNull();
  // A title of several words is found within the catalogue's fuller title.
  const capital = {
    docs: [
      { key: "/works/OL1W", title: "CAPITAL A CRITIQUE OF POLITICAL ECONOMY VOLUME II", author_name: ["Karl Marx"] },
    ],
  };
  expect(searchMatch(capital, { title: "Capital Volume II", authors: ["Karl Marx"], identifiers: [] })).toBe(
    capital.docs[0]!,
  );
  expect(searchMatch(capital, { title: "Capital Volume III", authors: ["Karl Marx"], identifiers: [] })).toBeNull();
  expect(searchMatch(SEARCH, { ...dune, authors: ["Somebody Else"] })).toBeNull();
  expect(searchMatch({ docs: [] }, dune)).toBeNull();
  expect(workFields(SEARCH.docs[0]!)).toEqual({
    "open-library.rating": 4.31,
    "open-library.ratingCount": 465,
    "open-library.pages": 604,
    "open-library.firstPublished": "1965",
    "open-library.url": "https://openlibrary.org/works/OL893414W",
  });
});

test("descriptions lose Open Library's source lines; dates keep their precision", () => {
  expect(workDescription(WORK)).toBe("Set on the desert planet Arrakis, Dune is the story of the boy Paul Atreides.");
  expect(workDescription({ description: { type: "/type/text", value: "Text." } })).toBe("Text.");
  expect(workDescription(null)).toBeNull();
  expect(publicationDate("March 3, 2020")).toBe("2020-03-03");
  expect(publicationDate("2001-05")).toBe("2001-05");
  expect(publicationDate("c1965")).toBe("1965");
  expect(publicationDate("unknown")).toBeNull();
});

test("a lookup by ISBN follows the edition to its work; without one it searches", async () => {
  const requested: string[] = [];
  const responses: Record<string, unknown> = {
    "/api/books": EDITION,
    "/books/OL59726263M.json": { works: [{ key: "/works/OL893414W" }] },
    "/works/OL893414W.json": WORK,
    "/works/OL893414W/ratings.json": { summary: { average: 4.3096, count: 465 } },
    "/search.json": SEARCH,
  };
  const network = {
    fetch: async (input: string) => {
      const url = new URL(input);
      requested.push(url.pathname);
      const body = responses[url.pathname];
      return new Response(body === undefined ? "{}" : JSON.stringify(body), { status: body === undefined ? 404 : 200 });
    },
  } as never;
  const byIsbn = await lookUp(network, {
    id: "b",
    title: "Dune",
    authors: ["Frank Herbert"],
    identifiers: [{ scheme: "isbn", value: "9780441172719" }],
  });
  expect(byIsbn).toMatchObject({
    publisher: "Ace",
    description: "Set on the desert planet Arrakis, Dune is the story of the boy Paul Atreides.",
    "open-library.rating": 4.31,
  });
  expect(requested).not.toContain("/search.json");
  const bySearch = await lookUp(network, { id: "b", title: "Dune", authors: ["Frank Herbert"], identifiers: [] });
  expect(bySearch).toMatchObject({ "open-library.firstPublished": "1965", description: expect.any(String) });
  expect(await lookUp(network, { id: "b", title: "三体", authors: [], identifiers: [] })).toEqual({});
});

test("cover URLs ask for the large image and a 404 instead of a placeholder", () => {
  expect(coverUrl({ isbn: "9780441172719" })).toBe(
    "https://covers.openlibrary.org/b/isbn/9780441172719-L.jpg?default=false",
  );
  expect(coverUrl({ id: 12345 })).toBe("https://covers.openlibrary.org/b/id/12345-L.jpg?default=false");
  expect(coverIdOf({ cover_i: 12345 })).toBe(12345);
  for (const cover_i of [-1, 0, 1.5, "12345", undefined]) expect(coverIdOf({ cover_i })).toBeNull();
});

test("a cover comes by ISBN, else from the matched search result; null only when Open Library has none", async () => {
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
  const requested: string[] = [];
  let covers: Record<string, number> = {};
  let search: unknown = { docs: [{ ...SEARCH.docs[0]!, cover_i: 777 }] };
  const network = {
    fetch: async (input: string) => {
      const url = new URL(input);
      requested.push(`${url.host}${url.pathname}`);
      if (url.host === "covers.openlibrary.org") {
        const status = covers[url.pathname] ?? 404;
        return new Response(status === 200 ? JPEG : "", { status });
      }
      return new Response(JSON.stringify(url.pathname === "/search.json" ? search : {}), { status: 200 });
    },
  } as never;
  const dune = { id: "b", title: "Dune", authors: ["Frank Herbert"], identifiers: [] };
  const withIsbn = { ...dune, identifiers: [{ scheme: "isbn", value: "9780441172719" }] };

  covers = { "/b/isbn/9780441172719-L.jpg": 200 };
  expect(new Uint8Array((await lookUpCover(network, withIsbn))!.bytes as ArrayBuffer)).toEqual(JPEG);
  expect(requested).toEqual(["covers.openlibrary.org/b/isbn/9780441172719-L.jpg"]);

  // No edition cover: the work's cover from the same strict search match.
  requested.length = 0;
  covers = { "/b/id/777-L.jpg": 200 };
  expect(await lookUpCover(network, withIsbn)).not.toBeNull();
  expect(requested).toEqual([
    "covers.openlibrary.org/b/isbn/9780441172719-L.jpg",
    "openlibrary.org/search.json",
    "covers.openlibrary.org/b/id/777-L.jpg",
  ]);

  // Nothing matched, no cover id, or a cover id without an image: none.
  expect(await lookUpCover(network, { ...dune, title: "Dune Messiah" })).toBeNull();
  search = SEARCH;
  expect(await lookUpCover(network, dune)).toBeNull();
  search = { docs: [{ ...SEARCH.docs[0]!, cover_i: 778 }] };
  expect(await lookUpCover(network, dune)).toBeNull();
  expect(await lookUpCover(network, { ...dune, title: "三体" })).toBeNull();

  // A failure is not "no cover": it rejects, so an earlier cover is kept.
  covers = { "/b/isbn/9780441172719-L.jpg": 503 };
  await expect(lookUpCover(network, withIsbn)).rejects.toMatchObject({ code: "plugin/network-failed" });
  const denied = {
    fetch: async () => {
      throw Object.assign(new Error("Destination is outside the plugin's declared network access"), {
        code: "plugin/network-denied",
      });
    },
  } as never;
  await expect(lookUpCover(denied, withIsbn)).rejects.toMatchObject({ code: "plugin/network-denied" });
});
