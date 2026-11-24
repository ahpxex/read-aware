import { expect, test } from "bun:test";
import { lookUp } from "../src/index";
import { editionFields, publicationDate, searchMatch, workDescription, workFields } from "../src/open-library";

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
