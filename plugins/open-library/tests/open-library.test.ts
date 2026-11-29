import { expect, test } from "bun:test";
import { lookUp, lookUpCover } from "../src/index";
import {
  coverIdOf,
  coverUrl,
  editionFields,
  publicationDate,
  searchMatch,
  titleParts,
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
});

test("a catalogue title may add words inside the book's title, not around it", () => {
  // Records from live searches (2026-11-29).
  const first = (title: string, author: string, subtitle?: string) => ({
    docs: [{ key: "/works/OL1W", title, ...(subtitle ? { subtitle } : {}), author_name: [author] }],
  });
  const book = (title: string, author: string) => ({ title, authors: [author], identifiers: [] });
  const martin = "George R. R. Martin";
  const boxSet =
    "A Song of Ice and Fire (A Game of Thrones / A Clash of Kings / A Storm of Swords / A Feast for Crows / A Dance with Dragons)";
  expect(searchMatch(first(boxSet, martin), book("A Song of Ice and Fire: A Clash of Kings", martin))).toBeNull();
  expect(
    searchMatch(
      first(
        "Chronicles of Narnia (Lion, the Witch, and the Wardrobe / Prince Caspian / Voyage of the Dawn Treader)",
        "C. S. Lewis",
      ),
      book("Chronicles of Narnia: Prince Caspian", "C. S. Lewis"),
    ),
  ).toBeNull();
  const collectors =
    "Collector's Edition, the Hobbit, the Silmarillion, the Fellowship of the Ring, the Two Towers, the Return of the King";
  expect(searchMatch(first(collectors, "J.R.R. Tolkien"), book("The Two Towers", "J.R.R. Tolkien"))).toBeNull();
  expect(
    searchMatch(
      first("Tea with Mr. Tumnus (The Chronicles of Narnia: The Lion, The Witch and The Wardrobe)", "C. S. Lewis"),
      book("The Lion, the Witch and the Wardrobe", "C. S. Lewis"),
    ),
  ).toBeNull();
  // A fuller title that goes on from the whole of the book's: an alternative title, a fuller name.
  expect(
    searchMatch(
      first("Twelfth Night, or What You Will", "William Shakespeare"),
      book("Twelfth Night", "William Shakespeare"),
    ),
  ).not.toBeNull();
  expect(
    searchMatch(
      first("Don Quijote de la Mancha", "Miguel de Cervantes Saavedra"),
      book("Don Quijote", "Miguel de Cervantes Saavedra"),
    ),
  ).not.toBeNull();
  // Words added inside: a folded subtitle, a joining phrase, a volume named in brackets.
  const rowling = "J. K. Rowling";
  expect(
    searchMatch(
      first("Harry Potter and the Chamber of Secrets", rowling),
      book("Harry Potter: The Chamber of Secrets", rowling),
    ),
  ).not.toBeNull();
  expect(
    searchMatch(
      first("In Search of Lost Time (Swann's Way)", "Marcel Proust"),
      book("In Search of Lost Time: Swann's Way", "Marcel Proust"),
    ),
  ).not.toBeNull();
  // The book's own bracketed note is no part of its title.
  expect(
    searchMatch(
      first("Capital", "Karl Marx", "A Critique of Political Economy, Volume II"),
      book("Capital Volume II (Penguin Classics)", "Karl Marx"),
    ),
  ).not.toBeNull();
  // Catalogues drop apostrophes.
  expect(
    searchMatch(first("Lacan A Beginners Guide", "Lionel Bailly"), book("Lacan: A Beginner's Guide", "Lionel Bailly")),
  ).not.toBeNull();
});

test("an author is the same person with or without middle names and initials", () => {
  const record = { docs: [{ key: "/works/OL1W", title: "Grokking Algorithms", author_name: ["Aditya Y. Bhargava"] }] };
  const book = (author: string) => ({ title: "Grokking Algorithms", authors: [author], identifiers: [] });
  expect(searchMatch(record, book("Aditya Bhargava"))).not.toBeNull();
  expect(searchMatch(record, book("Aditya Y. Bhargava"))).not.toBeNull();
  expect(searchMatch(record, book("Bhargava"))).not.toBeNull();
  expect(searchMatch(record, book("Aditya Singh"))).toBeNull();
  // Names written without spaces are one word: one holds the other.
  const santi = { docs: [{ key: "/works/OL2W", title: "三体", author_name: ["刘慈欣"] }] };
  expect(searchMatch(santi, { title: "三体", authors: ["刘慈欣著"], identifiers: [] })).not.toBeNull();
  expect(workFields(SEARCH.docs[0]!)).toEqual({
    "open-library.rating": 4.31,
    "open-library.ratingCount": 465,
    "open-library.pages": 604,
    "open-library.firstPublished": "1965",
    "open-library.url": "https://openlibrary.org/works/OL893414W",
  });
});

test("a subtitle is weighed apart from the main title", () => {
  const refactoring = { title: "Refactoring: Improving the Design of Existing Code", authors: [], identifiers: [] };
  const record = (title: string, subtitle?: string) => ({
    docs: [{ key: "/works/OL1W", title, ...(subtitle ? { subtitle } : {}), author_name: ["Martin Fowler"] }],
  });
  // The same subtitle, or a book without one: the same book.
  expect(searchMatch(record("Refactoring", "Improving the Design of Existing Code"), refactoring)).not.toBeNull();
  expect(
    searchMatch(record("Refactoring", "improving the design of existing code, 2nd edition"), refactoring),
  ).not.toBeNull();
  expect(
    searchMatch(record("Refactoring", "Improving the Design"), { ...refactoring, title: "Refactoring" }),
  ).not.toBeNull();
  // Another subtitle, or none, under the same main title is another book: a series
  // name before the colon finds the collection (live, 2026-11-29).
  expect(searchMatch(record("Refactoring", "Ruby Edition"), refactoring)).toBeNull();
  expect(searchMatch(record("Refactoring"), refactoring)).toBeNull();
  const omnibus = {
    docs: [{ key: "/works/OL27448W", title: "The Lord of the Rings", author_name: ["J.R.R. Tolkien"] }],
  };
  expect(
    searchMatch(omnibus, {
      title: "The Lord of the Rings: The Two Towers",
      authors: ["J.R.R. Tolkien"],
      identifiers: [],
    }),
  ).toBeNull();
  const marx = { authors: ["Karl Marx"], identifiers: [] };
  const volume3 = {
    docs: [
      {
        key: "/works/OL2W",
        title: "Capital",
        subtitle: "A Critique of Political Economy, Vol. 3",
        author_name: ["Karl Marx"],
      },
    ],
  };
  expect(searchMatch(volume3, { ...marx, title: "Capital: A Critique of Political Economy, Volume II" })).toBeNull();
  expect(searchMatch(volume3, { ...marx, title: "Capital: Volume II" })).toBeNull();
  expect(searchMatch(volume3, { ...marx, title: "Capital Volume II" })).toBeNull();
  // A subtitle the record folds into its title, or keeps apart, is still found word by word.
  const folded = { docs: [{ ...volume3.docs[0]!, title: "Capital : a Critique of Political Economy : Volume II" }] };
  delete (folded.docs[0] as { subtitle?: string }).subtitle;
  expect(searchMatch(folded, { ...marx, title: "Capital: Volume II" })).not.toBeNull();
  const apart = { docs: [{ ...volume3.docs[0]!, subtitle: "A Critique of Political Economy, Volume II" }] };
  expect(searchMatch(apart, { ...marx, title: "Capital Volume II" })).not.toBeNull();
  expect(titleParts("Dune (Dune Chronicles, Book 1)")).toEqual({ main: "Dune", subtitle: null });
  expect(titleParts("Sapiens — A Brief History (Illustrated)")).toEqual({
    main: "Sapiens",
    subtitle: "A Brief History",
  });
  expect(titleParts("三体")).toEqual({ main: "三体", subtitle: null });
});

test("a search asks for the whole title, then its main part", async () => {
  // Open Library's `title` query matches only the catalogue's main title.
  const catalogue: Record<string, unknown> = {
    Refactoring: {
      docs: [
        {
          key: "/works/OL16551230W",
          title: "Refactoring",
          subtitle: "Improving the Design of Existing Code",
          author_name: ["Martin Fowler"],
          cover_i: 9001,
        },
      ],
    },
    Capital: {
      docs: [
        {
          key: "/works/OL3W",
          title: "Capital",
          subtitle: "A Critique of Political Economy, Vol. 3",
          author_name: ["Karl Marx"],
        },
      ],
    },
    "Capital: A Critique of Political Economy, Volume II": {
      docs: [
        { key: "/works/OL4W", title: "CAPITAL A CRITIQUE OF POLITICAL ECONOMY VOLUME II", author_name: ["Karl Marx"] },
      ],
    },
  };
  const searched: string[] = [];
  const network = {
    fetch: async (input: string) => {
      const url = new URL(input);
      if (url.pathname === "/search.json") {
        const title = url.searchParams.get("title")!;
        searched.push(title);
        return new Response(JSON.stringify(catalogue[title] ?? { docs: [] }), { status: 200 });
      }
      if (url.host === "covers.openlibrary.org")
        return new Response(url.pathname === "/b/id/9001-L.jpg" ? new Uint8Array([0xff, 0xd8]) : "", {
          status: url.pathname === "/b/id/9001-L.jpg" ? 200 : 404,
        });
      return new Response("{}", { status: 404 });
    },
  } as never;
  const book = (title: string, author: string) => ({ id: "b", title, authors: [author], identifiers: [] });

  const refactoring = book("Refactoring: Improving the Design of Existing Code", "Martin Fowler");
  expect(await lookUp(network, refactoring)).toMatchObject({
    "open-library.url": "https://openlibrary.org/works/OL16551230W",
  });
  expect(searched).toEqual(["Refactoring: Improving the Design of Existing Code", "Refactoring"]);
  searched.length = 0;
  expect(await lookUpCover(network, refactoring)).not.toBeNull();
  expect(searched).toEqual(["Refactoring: Improving the Design of Existing Code", "Refactoring"]);

  // A title without a subtitle, or one the catalogue holds whole, is asked once.
  searched.length = 0;
  await lookUp(network, book("Refactoring", "Martin Fowler"));
  expect(searched).toEqual(["Refactoring"]);
  searched.length = 0;
  expect(await lookUp(network, book("Capital: A Critique of Political Economy, Volume II", "Karl Marx"))).toMatchObject(
    { "open-library.url": "https://openlibrary.org/works/OL4W" },
  );
  expect(searched).toEqual(["Capital: A Critique of Political Economy, Volume II"]);

  // The main part finds another volume: no answer, for fields and cover alike.
  searched.length = 0;
  const volume2 = book("Capital: Volume II", "Karl Marx");
  expect(await lookUp(network, volume2)).toEqual({});
  expect(await lookUpCover(network, volume2)).toBeNull();
  expect(searched).toEqual(["Capital: Volume II", "Capital", "Capital: Volume II", "Capital"]);

  // A main part too short for Open Library is not asked for.
  searched.length = 0;
  await lookUp(network, book("AI: A Modern Approach", "Stuart Russell"));
  expect(searched).toEqual(["AI: A Modern Approach"]);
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
