/**
 * Book metadata, tags and ratings for the agent (docs/features/book-metadata.md).
 *
 * The agent edits on the user's behalf: its field edits are the user's
 * values, so they win over the file's and providers' until reset. Provider
 * lookups are network calls through plugins the user installed with the
 * `library:metadata` consent.
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { AppError, errorCode, tagKey, type BookMetadataRecord, type Id } from "@read-aware/core";
import { arr, int, nul, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import type { RuntimeDeps } from "../ports";
import type { ThreadScope } from "../thread-scope";
import { normalizeBookIdParam, resolveBookId } from "./current-book";
import { pageOf } from "./paging";
import { textResult } from "./tool-result";

/** Books one tagging call may name, as the host's tagging command takes them. */
const MAX_BOOKS_PER_TAGGING = 100;
/** Books one lookup call may name: each is a network request, run one at a time. */
const MAX_BOOKS_PER_LOOKUP = 20;

/** The editable standard fields, as the model passes them. */
const FIELD_KEYS = [
  "subtitle",
  "authors",
  "series",
  "seriesIndex",
  "publisher",
  "published",
  "language",
  "isbn",
  "description",
  "subjects",
] as const;

/**
 * The record as the model reads it: each field's resolved value, with its
 * source only where it is not the file, and the other sources' differing
 * values so it can tell the user what changed or offer to switch.
 */
export function presentBookMetadata(record: BookMetadataRecord) {
  const fields: Record<string, unknown> = {};
  const sources: Record<string, string> = {};
  const alternatives: Record<string, Array<{ source: string; value: unknown }>> = {};
  for (const field of record.fields) {
    if (field.value !== null) fields[field.field] = field.value;
    if (field.source !== "file")
      sources[field.field] = field.value === null ? `${field.source} (cleared)` : field.source;
    const others = field.candidates
      .filter((candidate) => candidate.source !== field.source)
      .map(({ source, value }) => ({ source, value }));
    if (others.length) alternatives[field.field] = others;
  }
  return {
    fields,
    ...(Object.keys(sources).length ? { sources } : {}),
    ...(Object.keys(alternatives).length ? { alternatives } : {}),
    tags: record.tags,
    rating: record.rating,
  };
}

export function buildBookMetadataTools(scope: ThreadScope, deps: RuntimeDeps): AgentTool[] {
  const requireBook = async (bookId: Id) => {
    if (!(await deps.library.getBook(bookId)))
      throw new AppError("library/book-not-found", `Unknown book ${bookId}; ids come from list_books`);
  };

  const editBookMetadata: AgentTool = {
    name: "edit_book_metadata",
    label: "Edit book information",
    description:
      "Correct or fill a book's descriptive information when the user asks: subtitle, authors (all of them, in order; the shelf's author line follows), series and seriesIndex, publisher, published (YYYY, YYYY-MM or YYYY-MM-DD), language (BCP 47), isbn, description, subjects. Your edits are the user's values and win over the file's and providers' values. Pass null to show a field as empty; pass resetFields to drop an earlier edit so the field shows the file's or a provider's value again. Title changes and the rating go through update_book; tags through tag_books. bookId defaults to the current book. Returns the book's information afterwards.",
    parameters: obj({
      bookId: opt(str({ description: "Book id; defaults to the current book" })),
      fields: opt(
        obj({
          subtitle: opt(union([str({ maxLength: 2000 }), nul()])),
          authors: opt(union([arr(str({ maxLength: 500 }), { maxItems: 64 }), nul()])),
          series: opt(union([str({ maxLength: 2000 }), nul()])),
          seriesIndex: opt(union([num({ minimum: 0 }), nul()])),
          publisher: opt(union([str({ maxLength: 2000 }), nul()])),
          published: opt(union([str({ maxLength: 10 }), nul()])),
          language: opt(union([str({ maxLength: 35 }), nul()])),
          isbn: opt(
            union([str({ maxLength: 32, description: "ISBN-10 or ISBN-13; replaces the book's ISBN" }), nul()]),
          ),
          description: opt(union([str({ maxLength: 20000 }), nul()])),
          subjects: opt(union([arr(str({ maxLength: 500 }), { maxItems: 64 }), nul()])),
        }),
      ),
      resetFields: opt(arr(oneOf(FIELD_KEYS), { maxItems: FIELD_KEYS.length })),
    }),
    executionMode: "sequential",
    execute: async (_id, params) => {
      const {
        bookId,
        fields = {},
        resetFields = [],
      } = params as {
        bookId?: string;
        fields?: Partial<Record<(typeof FIELD_KEYS)[number], unknown>>;
        resetFields?: Array<(typeof FIELD_KEYS)[number]>;
      };
      if (!Object.keys(fields).length && !resetFields.length)
        throw new AppError("library/invalid-metadata", "Pass fields to set or resetFields");
      const target = resolveBookId(scope, bookId);
      await requireBook(target);
      const { isbn, ...rest } = fields;
      const change: Record<string, unknown> = { ...rest };
      const reset: string[] = resetFields.filter((key) => key !== "isbn");
      if (isbn !== undefined || resetFields.includes("isbn")) {
        // The ISBN is one entry among the book's identifiers; the others stay.
        const current = await deps.library.getBookMetadata(target);
        const identifiers =
          (current?.fields.find((field) => field.field === "identifiers")?.value as
            | Array<{ scheme: string; value: string }>
            | null
            | undefined) ?? [];
        if (resetFields.includes("isbn") && isbn === undefined) reset.push("identifiers");
        else {
          const others = identifiers.filter((identifier) => identifier.scheme !== "isbn");
          const next = typeof isbn === "string" && isbn ? [...others, { scheme: "isbn", value: isbn }] : others;
          change.identifiers = next.length ? next : null;
        }
      }
      const record = await deps.library.editBookFields(target, { fields: change, reset });
      if (!record) throw new AppError("library/book-not-found", "The book was removed while editing");
      return textResult({ bookId: target, ...presentBookMetadata(record) });
    },
  };

  const tagBooks: AgentTool = {
    name: "tag_books",
    label: "Tag books",
    description:
      scope.kind === "book"
        ? "Add or remove tags on the current book when the user asks or agrees. Tags are the user's own labels (any language, up to 64 characters); prefer existing tag spellings. Returns the book's tags afterwards."
        : `Add or remove tags on 1-${MAX_BOOKS_PER_TAGGING} books in one change, when the user asks or agrees (e.g. to organize the shelf). Tags are the user's own labels (any language, up to 64 characters); reuse existing tags (manage_tags lists them) rather than near-duplicates. Returns each book's tags afterwards.`,
    parameters:
      scope.kind === "book"
        ? obj({
            add: opt(arr(str({ minLength: 1, maxLength: 64 }), { maxItems: 64 })),
            remove: opt(arr(str({ minLength: 1, maxLength: 64 }), { maxItems: 64 })),
          })
        : obj({
            bookIds: arr(str({ minLength: 1, maxLength: 256 }), { minItems: 1, maxItems: MAX_BOOKS_PER_TAGGING }),
            add: opt(arr(str({ minLength: 1, maxLength: 64 }), { maxItems: 64 })),
            remove: opt(arr(str({ minLength: 1, maxLength: 64 }), { maxItems: 64 })),
          }),
    executionMode: "sequential",
    execute: async (_id, params) => {
      const { bookIds, add, remove } = params as { bookIds?: string[]; add?: string[]; remove?: string[] };
      if (!add?.length && !remove?.length) throw new AppError("library/invalid-tag", "Pass tags to add or remove");
      const targets = (scope.kind === "book" ? [scope.bookId] : [...new Set(bookIds)]) as Id[];
      const shelf = new Set((await deps.library.getBooks(targets)).map((book) => book.id));
      const unknown = targets.filter((id) => !shelf.has(id));
      // Nothing is written when any named book does not exist.
      if (unknown.length) throw new AppError("library/book-not-found", `Unknown book IDs: ${unknown.join(", ")}`);
      await deps.library.changeBookTags(targets, { add, remove });
      const after = new Map((await deps.library.getBooks(targets)).map((book) => [book.id, book.tags ?? []]));
      return textResult({ books: targets.map((bookId) => ({ bookId, tags: after.get(bookId) ?? [] })) });
    },
  };

  const manageTags: AgentTool = {
    name: "manage_tags",
    label: "Manage tags",
    description:
      "The shelf's tags across all books. action=list returns the tags with how many books carry each: {tags,total,nextOffset}; search narrows them by part of the name. action=rename (name, to) renames a tag on every book, and renaming onto an existing tag merges the two. action=remove (name) takes the tag off every book; books themselves are untouched. Rename and remove only when the user asks or agrees.",
    parameters: obj({
      action: oneOf(["list", "rename", "remove"]),
      name: opt(str({ minLength: 1, maxLength: 64 })),
      to: opt(str({ minLength: 1, maxLength: 64 })),
      search: opt(str({ minLength: 1, maxLength: 64, description: "Part of the tag names to list" })),
      offset: opt(int({ minimum: 0 })),
    }),
    executionMode: "sequential",
    execute: async (_id, params) => {
      const { action, name, to, search, offset } = params as {
        action: "list" | "rename" | "remove";
        name?: string;
        to?: string;
        search?: string;
        offset?: number;
      };
      if (action === "list") {
        const part = search && tagKey(search);
        const tags = (await deps.library.listTags()).filter((tag) => !part || tagKey(tag.name).includes(part));
        const { page, ...rest } = pageOf(tags, { offset });
        return textResult({ tags: page, ...rest });
      }
      if (!name) throw new AppError("library/invalid-tag", `${action} needs name`);
      if (action === "rename") {
        if (!to) throw new AppError("library/invalid-tag", "rename needs to");
        await deps.library.renameTag(name, to);
      } else await deps.library.removeTag(name);
      // What the change left of the tags it named, not the shelf's whole list.
      const named = [name, to].flatMap((tag) => (tag ? [tagKey(tag)] : []));
      const left = (await deps.library.listTags()).filter((tag) => named.includes(tagKey(tag.name)));
      return textResult({ updated: true, tags: left });
    },
  };

  const lookUpMetadata: AgentTool = {
    name: "look_up_book_metadata",
    label: "Look up book information",
    description: `Look books up with a metadata provider plugin the user installed (e.g. a ratings or catalogue source) and record what it finds as that provider's values; omit everything to list the active providers. Each lookup is a network request: use it when the user asks for information the books lack, ${MAX_BOOKS_PER_LOOKUP} books per call at most. Provider values never replace the user's own or the file's; get_book_overview shows them. Without a providerId the only active provider is used.`,
    parameters: obj({
      providerId: opt(str({ minLength: 1, maxLength: 64 })),
      bookIds: opt(
        arr(str({ minLength: 1, maxLength: 256 }), {
          minItems: 1,
          maxItems: MAX_BOOKS_PER_LOOKUP,
          description: "Defaults to the current book in a book thread",
        }),
      ),
    }),
    executionMode: "sequential",
    execute: async (_id, params, signal) => {
      const { providerId, bookIds } = params as { providerId?: string; bookIds?: string[] };
      const providers = await deps.library.listMetadataProviders();
      if (!providerId && !bookIds) return textResult({ providers });
      const provider = providerId
        ? providers.find((entry) => entry.providerId === providerId)
        : providers.length === 1
          ? providers[0]
          : undefined;
      if (!provider)
        throw new AppError(
          "plugin/service-unavailable",
          providers.length
            ? `Name one of the active providers: ${providers.map((entry) => entry.providerId).join(", ")}`
            : "No metadata provider is active; the user can install one from the plugin marketplace",
        );
      const targets = (
        bookIds ? [...new Set(bookIds)] : [resolveBookId(scope, normalizeBookIdParam(undefined))]
      ) as Id[];
      const results: Array<{ bookId: string; found?: number; errorCode?: string }> = [];
      for (const bookId of targets) {
        signal?.throwIfAborted();
        try {
          results.push({ bookId, found: await deps.library.lookUpBookMetadata(provider.providerId, bookId, signal) });
        } catch (error) {
          // One book's failure does not stop the others; the receipt names it.
          deps.log?.warn("metadata lookup failed for a book", error);
          results.push({ bookId, errorCode: errorCode(error) ?? "internal" });
        }
      }
      return textResult({ providerId: provider.providerId, results });
    },
  };

  return scope.kind === "book"
    ? [editBookMetadata, tagBooks, lookUpMetadata]
    : [editBookMetadata, tagBooks, manageTags, lookUpMetadata];
}
