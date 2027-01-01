import type { PluginAnnotationsDomain } from "@read-aware/plugin-types";
import { restricted, restrictSurface, type RestrictedPolicy } from "../plugin-restricted-surface";
import {
  AppError,
  type AnnotationItem,
  type AnnotationMutation,
  type AnnotationSnapshot,
  type BookNotesDocument,
  validateAnnotationMutations,
} from "@read-aware/core";
import { bookQuestionThreads, booksWithQuestions } from "@/features/ai/runtime";
import { bookNotesDocument, booksWithNotes } from "@/features/annotations/runtime";
import type { PluginContext } from "@/features/plugins/lib/plugin-types";
import { pluginObjectAccessDenied, runFenced } from "@/domain/plugin-object-access";
import { guardMutationTree } from "./helpers";
import { createLogger } from "@/platform/logger";
import type { PluginActorKit } from "./kit";

const log = createLogger("plugins");

/** An item as plugins get it: with the token a conditional change names. */
const withRevision = (snapshot: AnnotationSnapshot | null) =>
  snapshot && { ...snapshot.annotation, revision: snapshot.revision };

/** What the reader knows a mark by: what they wrote, or the passage it is on. */
const wordsOf = (item: AnnotationItem): string =>
  item.kind === "note" ? item.body || (item.quotedText ?? "") : item.text;

/** The annotations domain, with book-grant narrowing. */
export function installAnnotationsDomain(
  kit: PluginActorKit,
  ctx: PluginContext,
  annotations: NonNullable<PluginActorKit["domain"]["annotations"]>,
): void {
  const { lifecycle, objectAccess, scopedRead, scopedCommand, domain, confirmDeletion, track, trackedOn } = kit;
  // A book's name and chapters are the library's, what was asked about it the conversations'.
  const readDocument = domain.library
    ? async (bookId: string, signal?: AbortSignal): Promise<BookNotesDocument | null> => {
        if (typeof bookId !== "string" || !bookId.trim() || bookId.length > 512)
          throw new AppError("annotations/invalid-input", "A book ID is required");
        const questions = domain.conversations ? await bookQuestionThreads(bookId) : [];
        return bookNotesDocument(bookId, questions, signal);
      }
    : undefined;
  ctx.domains.annotations = {
    queries: {
      page: annotations.queries.page,
      get: async (annotationId) => withRevision(await annotations.queries.inspect(annotationId)),
      list: annotations.queries.list,
      ...(readDocument && {
        document: (bookId, options) =>
          lifecycle.read(
            "annotations.queries.document",
            (signal) => readDocument(bookId, signal),
            kit.callSignal(options),
          ),
        documentBooks: (options) =>
          lifecycle.read(
            "annotations.queries.documentBooks",
            async (signal) => booksWithNotes(domain.conversations ? await booksWithQuestions() : [], signal),
            kit.callSignal(options),
          ),
      }),
    },
    events: {
      subscribe: trackedOn(annotations.events.subscribe),
      observe: (query, handler) => track(() => ({ dispose: annotations.events.observe(query, handler) })),
    },
  };
  /**
   * Asks about what a batch deletes, which a note emptied of its words is too.
   * What is gone already needs no question: the batch fails on it.
   */
  const confirmRemovals = async (changes: readonly AnnotationMutation[]): Promise<void> => {
    validateAnnotationMutations([...changes]);
    const found = await Promise.all(
      changes
        .filter((change) => change.op === "remove" || (change.op === "updateNote" && !change.body.trim()))
        .map(async ({ op, annotationId }) => ({
          op,
          item: (await annotations.queries.inspect(annotationId))?.annotation,
        })),
    );
    const names = found.flatMap(({ op, item }) =>
      item && (op === "remove" || (item.kind === "note" && item.body.trim())) ? [wordsOf(item)] : [],
    );
    if (names.length) await confirmDeletion({ kind: "marks", names });
    lifecycle.assertActive("annotations.commands.applyChanges");
  };
  if (annotations.commands) {
    ctx.domains.annotations.commands = guardMutationTree(
      {
        createHighlight: async (input: Parameters<NonNullable<typeof annotations.commands>["createHighlight"]>[0]) => {
          if (input.range !== undefined && !domain.library)
            throw new AppError("annotations/forbidden", "Range validation requires library read access");
          return annotations.commands!.createHighlight(input, lifecycle.signal);
        },
        applyChanges: async (changes: AnnotationMutation[]) => {
          await confirmRemovals(changes);
          return annotations.commands!.applyChanges(changes, lifecycle.signal);
        },
        createNote: async (input: Parameters<NonNullable<typeof annotations.commands>["createNote"]>[0]) => {
          if (input.range !== undefined && !domain.library)
            throw new AppError("annotations/forbidden", "Range validation requires library read access");
          return annotations.commands!.createNote(input, lifecycle.signal);
        },
      },
      (operation) => lifecycle.assertActive(operation),
      "domains.annotations.commands",
    );
  }
  if (objectAccess.restricted) {
    const rawQueries = annotations.queries;
    const verifyPage = (operation: string) => (page: import("@read-aware/core").AnnotationPage) => {
      for (const item of page.items) objectAccess.assertReturnedBook(item.bookId, operation);
    };
    const commandPolicy = (
      rawCommands: NonNullable<typeof annotations.commands>,
    ): RestrictedPolicy<NonNullable<PluginAnnotationsDomain["commands"]>> => ({
      applyChanges: restricted.command(async (changes) => {
        if (!Array.isArray(changes) || changes.length === 0)
          throw pluginObjectAccessDenied("annotations.commands.applyChanges");
        const snapshots = await Promise.all(changes.map((change) => annotations.queries.inspect(change.annotationId)));
        const bookIds = new Set<string>();
        for (const snapshot of snapshots) {
          if (!snapshot) throw pluginObjectAccessDenied("annotations.commands.applyChanges");
          objectAccess.assertReturnedBook(snapshot.annotation.bookId, "annotations.commands.applyChanges");
          bookIds.add(snapshot.annotation.bookId);
        }
        if (bookIds.size !== 1) throw pluginObjectAccessDenied("annotations.commands.applyChanges");
        const bookId = [...bookIds][0];
        return runFenced(
          objectAccess.beginBook(bookId, "annotations.commands.applyChanges"),
          async (access) => {
            await confirmRemovals(changes);
            return rawCommands.applyChanges(changes, access.signal);
          },
          { signals: [lifecycle.signal] },
        );
      }),
      createHighlight: restricted.command(async (input) => {
        // Same permission rule as the unrestricted command: range validation reads the book source.
        if (input.range !== undefined && !domain.library)
          throw new AppError("annotations/forbidden", "Range validation requires library read access");
        if (input.range && input.range.bookId !== input.bookId)
          throw pluginObjectAccessDenied("annotations.commands.createHighlight");
        return scopedCommand(
          input.bookId,
          "annotations.commands.createHighlight",
          (signal) => rawCommands.createHighlight(input, signal),
          undefined,
          true,
          (value) => objectAccess.assertReturnedBook(value.bookId, "annotations.commands.createHighlight"),
        );
      }),
      createNote: restricted.command(async (input) => {
        if (input.range !== undefined && !domain.library)
          throw new AppError("annotations/forbidden", "Range validation requires library read access");
        if (input.range && input.range.bookId !== input.bookId)
          throw pluginObjectAccessDenied("annotations.commands.createNote");
        return scopedCommand(
          input.bookId,
          "annotations.commands.createNote",
          (signal) => rawCommands.createNote(input, signal),
          undefined,
          true,
          (value) => objectAccess.assertReturnedBook(value.bookId, "annotations.commands.createNote"),
        );
      }),
    });
    ctx.domains.annotations = restrictSurface<PluginAnnotationsDomain>(lifecycle, "domains.annotations", {
      queries: {
        page: restricted.read(async (input) => {
          const bookId = input?.bookId;
          if (!bookId) throw pluginObjectAccessDenied("annotations.queries.page");
          return scopedRead(
            bookId,
            "annotations.queries.page",
            () => rawQueries.page(input),
            undefined,
            verifyPage("annotations.queries.page"),
          );
        }),
        get: restricted.read(async (annotationId) => {
          const operation = "annotations.queries.get";
          lifecycle.assertActive(operation);
          const snapshot = await lifecycle.read(operation, () => rawQueries.inspect(annotationId));
          if (snapshot) objectAccess.assertReturnedBook(snapshot.annotation.bookId, operation);
          return withRevision(snapshot);
        }),
        list: restricted.read(async (filter) => {
          const bookId = filter?.bookId;
          if (!bookId) throw pluginObjectAccessDenied("annotations.queries.list");
          return scopedRead(
            bookId,
            "annotations.queries.list",
            () => rawQueries.list(filter),
            undefined,
            (items) => {
              for (const item of items) objectAccess.assertReturnedBook(item.bookId, "annotations.queries.list");
            },
          );
        }),
        document: readDocument
          ? restricted.read((bookId, options) =>
              scopedRead(bookId, "annotations.queries.document", (signal) => readDocument(bookId, signal), options),
            )
          : restricted.absent,
        documentBooks: readDocument ? restricted.deny : restricted.absent,
      },
      events: {
        subscribe: restricted.deny,
        observe: restricted.observe((query, handler) => {
          if (query.kind !== "page" || !query.query?.bookId)
            throw pluginObjectAccessDenied("annotations.events.observe");
          const bookId = query.query.bookId;
          objectAccess.assertBook(bookId, "annotations.events.observe");
          return () => ({
            dispose: annotations.events.observe(query, (event) => {
              try {
                objectAccess.assertBook(bookId, "annotations.events.observe");
                if (event.status === "ready" && event.result.kind === "page")
                  verifyPage("annotations.events.observe")(event.result.page);
              } catch (error) {
                log.debug("annotation observation outside book grant", error);
                return;
              }
              return handler(event);
            }),
          });
        }),
      },
      commands: annotations.commands ? commandPolicy(annotations.commands) : restricted.absent,
    });
  }
}
