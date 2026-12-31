/**
 * More Groupings: the shelf by tag, by series, by language, by decade and by
 * publisher, beside the app's own groupings. What it goes by is what is known
 * of the books already: their files, a metadata provider, the reader's edits.
 */
import type { PluginContext, PluginModule, PluginShelfGroups } from "@read-aware/plugin-types";
import { decadeOf, languageOf, named, shelfGroups, type GroupOrder, type Membership } from "./groups";
import { localized } from "./strings";

/** How many books the host tells the metadata of at once. */
const BOOKS_AT_ONCE = 500;
/** An import brings its books' metadata one by one: the shelf is divided anew once they have settled. */
const SETTLE_MS = 800;

type Facet = {
  id: "tags" | "series" | "language" | "decade" | "publisher";
  order: GroupOrder;
  /** Its books' groups. */
  read(bookIds: string[]): Promise<Map<string, readonly Membership[]>>;
};

function facets(ctx: PluginContext): Facet[] {
  const { books } = ctx.domains.library!.queries;

  /** From what the shelf itself knows of a book. */
  const known = (of: (book: { tags?: string[]; series?: string }) => Membership[]): Facet["read"] => {
    return async () => new Map((await books.list()).map((book) => [book.id, of(book)]));
  };
  /** From one field of its metadata. */
  const described = (field: string, of: (value: unknown) => Membership[]): Facet["read"] => {
    return async (bookIds) => {
      const parts: string[][] = [];
      for (let start = 0; start < bookIds.length; start += BOOKS_AT_ONCE)
        parts.push(bookIds.slice(start, start + BOOKS_AT_ONCE));
      const answers = await Promise.all(parts.map((part) => books.listMetadata({ bookIds: part, fields: [field] })));
      return new Map(answers.flat().map(({ bookId, fields }) => [bookId, of(fields[field])]));
    };
  };

  return [
    { id: "tags", order: "name", read: known((book) => (book.tags ?? []).flatMap(named)) },
    { id: "series", order: "name", read: known((book) => named(book.series)) },
    { id: "language", order: "most", read: described("language", (value) => languageOf(value, ctx.locale)) },
    { id: "decade", order: "newest", read: described("published", (value) => decadeOf(value, ctx.locale)) },
    { id: "publisher", order: "name", read: described("publisher", named) },
  ];
}

const plugin: PluginModule = {
  activate(ctx) {
    const registered = facets(ctx).map(({ id, order, read }) =>
      ctx.contributions.shelfFacets!.register({
        id,
        title: localized(id),
        provide: async ({ bookIds }): Promise<PluginShelfGroups> => {
          const asked = new Set(bookIds);
          const memberships = [...(await read(bookIds))].filter(([bookId]) => asked.has(bookId));
          return shelfGroups(new Map(memberships), order, ctx.locale);
        },
      }),
    );

    // The shelf asks again by itself when what it knows of a book changes. The
    // language, the date and the publisher it does not know.
    let revision = 0;
    let settling: ReturnType<typeof setTimeout> | undefined;
    const renew = () => {
      clearTimeout(settling);
      settling = setTimeout(() => {
        revision++;
        for (const facet of registered)
          facet
            .updateState({ revision, visible: true, enabled: true })
            .catch((error: unknown) => console.warn("The shelf could not be told of new metadata", error));
      }, SETTLE_MS);
    };
    const { events } = ctx.domains.library!;
    events.subscribe("book.metadataEdited", renew);
    events.subscribe("book.metadataExtracted", renew);
    events.subscribe("book.metadataProvided", renew);
  },
};

export default plugin;
