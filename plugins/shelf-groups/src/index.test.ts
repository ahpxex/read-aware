import { beforeEach, expect, test } from "bun:test";
import type { PluginContext, PluginShelfGroups } from "@read-aware/plugin-types";
import plugin from "./index";

type Facet = { id: string; provide(input: { bookIds: string[] }): Promise<PluginShelfGroups> };
let facets: Map<string, Facet>;
let revisions: Map<string, number[]>;
let events: Map<string, () => void>;
let questions: { bookIds: string[]; fields: string[] }[];
let shelf: { id: string; tags?: string[]; series?: string; fields: Record<string, unknown> }[];

function context(locale = "en") {
  return {
    locale,
    contributions: {
      shelfFacets: {
        register(facet: Facet) {
          facets.set(facet.id, facet);
          revisions.set(facet.id, []);
          return {
            dispose() {},
            updateState: async ({ revision }: { revision: number }) => {
              revisions.get(facet.id)!.push(revision);
              return { status: "applied" };
            },
          };
        },
      },
    },
    domains: {
      library: {
        queries: {
          books: {
            list: async () => shelf,
            listMetadata: async (query: { bookIds: string[]; fields: string[] }) => {
              questions.push(query);
              return shelf
                .filter(({ id }) => query.bookIds.includes(id))
                .map(({ id, fields }) => ({ bookId: id, fields }));
            },
          },
        },
        events: { subscribe: (event: string, handler: () => void) => (events.set(event, handler), { dispose() {} }) },
      },
    },
  } as unknown as PluginContext;
}

const divide = (id: string, bookIds = shelf.map((book) => book.id)) => facets.get(id)!.provide({ bookIds });

beforeEach(() => {
  facets = new Map();
  revisions = new Map();
  events = new Map();
  questions = [];
  shelf = [
    {
      id: "dune",
      tags: ["Desert", "Classic"],
      series: "Dune",
      fields: { language: "en", published: "1965", publisher: "Chilton" },
    },
    { id: "emma", tags: ["classic"], fields: { language: "en-GB", published: "1815-12", publisher: "John Murray" } },
    { id: "santi", fields: { language: "zh", published: "2008" } },
  ];
});

test("the shelf is divided by tag, series, language, decade and publisher", async () => {
  await plugin.activate(context());
  expect([...facets.keys()]).toEqual(["tags", "series", "language", "decade", "publisher"]);
  expect(await divide("tags")).toEqual({
    groups: [
      { id: "classic", label: "Classic" },
      { id: "desert", label: "Desert" },
    ],
    books: { dune: ["desert", "classic"], emma: ["classic"], santi: [] },
  });
  expect((await divide("series")).books).toEqual({ dune: ["dune"], emma: [], santi: [] });
  expect((await divide("language")).groups.map(({ label }) => label)).toEqual(["English", "Chinese"]);
  expect((await divide("decade")).groups.map(({ label }) => label)).toEqual(["2000s", "1960s", "1810s"]);
  expect((await divide("publisher")).books.santi).toEqual([]);
});

test("a long library is asked about in parts, and only the books asked for are answered", async () => {
  await plugin.activate(context());
  const bookIds = Array.from({ length: 1_001 }, (_, index) => `b${index}`);
  await divide("language", bookIds);
  expect(questions.map((question) => question.bookIds.length)).toEqual([500, 500, 1]);
  expect(Object.keys((await divide("tags", ["emma"])).books)).toEqual(["emma"]);
});

test("the metadata a whole import brings divides the shelf anew once", async () => {
  await plugin.activate(context());
  for (let book = 0; book < 20; book++) events.get("book.metadataExtracted")!();
  events.get("book.metadataEdited")!();
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  expect([...revisions.values()]).toEqual(Array.from({ length: 5 }, () => [1]));
});
