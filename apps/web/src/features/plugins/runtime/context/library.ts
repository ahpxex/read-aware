import type { PluginCallOptions, PluginLibraryDomain } from "@read-aware/plugin-types";
import { restricted, restrictSurface, type RestrictedPolicy } from "../plugin-restricted-surface";
import { AppError } from "@read-aware/core";
import { afterLocalKVWrites } from "@/platform/local-store";
import { openBookImageResource } from "@/domain/library-book-images";
import { importResourceBook } from "@/domain/library-resource-import";
import { chooseBookCoverResource } from "@/domain/library-covers";
import {
  bindSyncedVirtualBook,
  withVirtualBookBinding,
  findVirtualBookId,
  removeOwnedVirtualBook,
  invalidateOwnedVirtualBook,
  unbindVirtualBookDurably,
} from "@/features/plugins/lib/virtual-books";
import type { PluginContext } from "@/features/plugins/lib/plugin-types";
import { pluginObjectAccessDenied, runFenced } from "@/domain/plugin-object-access";
import { guardMutationTree } from "./helpers";
import type { PluginActorKit } from "./kit";

/** The library domain, with virtual-book bindings and book-grant narrowing. */
export function installLibraryDomain(
  kit: PluginActorKit,
  ctx: PluginContext,
  library: NonNullable<PluginActorKit["domain"]["library"]>,
): void {
  const {
    manifest,
    grantedBookAccess,
    lifecycle,
    callSignal,
    currentBook,
    objectAccess,
    scopedRead,
    scopedCommand,
    resources,
    operationActor,
    confirmDeletion,
    track,
    trackedOn,
  } = kit;
  ctx.domains.library = {
    queries: {
      tags: { list: library.queries.tags.list },
      collections: { list: library.queries.collections.list, booksIn: library.queries.collections.booksIn },
      // Named one by one: passing the host's object through would hand plugins
      // every query the host adds for itself.
      books: {
        list: library.queries.books.list,
        listMetadata: library.queries.books.listMetadata,
        listFormats: library.queries.books.listFormats,
        get: library.queries.books.get,
        getToc: library.queries.books.getToc,
        getMetadata: library.queries.books.getMetadata,
        getTextState: library.queries.books.getTextState,
        getChapterText: library.queries.books.getChapterText,
        getNavigationToc: (bookId, options) =>
          lifecycle.read(
            "library.getNavigationToc",
            (signal) => library.queries.books.getNavigationToc(bookId, signal),
            callSignal(options),
          ),
        listNavigationTargets: (input, options) =>
          lifecycle.read(
            "library.listNavigationTargets",
            (signal) => library.queries.books.listNavigationTargets(input, signal),
            callSignal(options),
          ),
        searchLocations: (input, options) =>
          lifecycle.read(
            "library.searchLocations",
            (signal) => library.queries.books.searchLocations(input, signal),
            callSignal(options),
          ),
        readRange: (input, options) =>
          lifecycle.read(
            "library.readRange",
            (signal) => library.queries.books.readRange(input, signal),
            callSignal(options),
          ),
        listReferences: (input, options) =>
          lifecycle.read(
            "library.listReferences",
            (signal) => library.queries.books.listReferences(input, signal),
            callSignal(options),
          ),
        listImages: (input, options) =>
          lifecycle.read(
            "library.listImages",
            (signal) => library.queries.books.listImages(input, signal),
            callSignal(options),
          ),
        openImageResource: (input) =>
          lifecycle.read("library.openImageResource", () => openBookImageResource(resources, input, lifecycle.signal)),
        readReference: (input, options) =>
          lifecycle.read(
            "library.readReference",
            (signal) => library.queries.books.readReference(input, signal),
            callSignal(options),
          ),
        searchText: (input, options) =>
          lifecycle.read(
            "library.searchText",
            (signal) => library.queries.books.searchText(input, signal),
            callSignal(options),
          ),
        getContentState: (bookId, options) =>
          lifecycle.read(
            "library.getContentState",
            (signal) => library.queries.books.getContentState(bookId, signal),
            callSignal(options),
          ),
      },
    },
    events: {
      subscribe: trackedOn(library.events.subscribe),
      observeInvalidation: (handler) => track(() => ({ dispose: library.events.observeInvalidation(handler) })),
    },
  };
  /**
   * Asks about the books of a removal and returns the ids it asked about, which
   * are the ones to remove: nothing else the command would understand as an id
   * gets past the question. A book that is not there needs none.
   */
  const confirmBooks = async (bookIds: readonly unknown[]): Promise<string[]> => {
    if (!Array.isArray(bookIds) || !bookIds.every((id): id is string => typeof id === "string" && id.trim() !== ""))
      throw new AppError("library/invalid-removal", "Book IDs are required");
    const ids = [...bookIds];
    const books = (await library.queries.books.list()).filter(({ id }) => ids.includes(id));
    if (books.length) await confirmDeletion({ kind: "books", names: books.map(({ title }) => title) });
    lifecycle.assertActive("library.commands.books.remove");
    return ids;
  };
  if (library.commands) {
    const { remove, removeMany } = library.commands.books;
    const commands = {
      books: {
        prepareText: (
          bookId: string,
          options?: import("@read-aware/core").BookTextPrepareOptions,
          call?: PluginCallOptions,
        ) => library.commands!.books.prepareTextFully(bookId, options, callSignal(call)),
        importBook: (input: { fileName: string; data: ArrayBuffer | Uint8Array }, options?: PluginCallOptions) =>
          library.commands!.books.importBook(input, callSignal(options)),
        importResource: (id: string, options?: PluginCallOptions) =>
          importResourceBook(resources, id, operationActor, callSignal(options)),
        editMetadata: library.commands.books.editMetadata,
        editFields: library.commands.books.editFields,
        changeTags: library.commands.books.changeTags,
        rate: library.commands.books.rate,
        chooseCover: (bookId: string, resourceId: string) =>
          chooseBookCoverResource(resources, bookId, resourceId, operationActor, lifecycle.signal),
        resetCover: library.commands.books.resetCover,
        setStarred: library.commands.books.setStarred,
        remove: async (bookId: string) => {
          const [id] = await confirmBooks([bookId]);
          return remove(id!);
        },
        removeMany: async (bookIds: string[]) => {
          return removeMany(await confirmBooks(bookIds));
        },
        addVirtualBook: async (
          input: Parameters<
            NonNullable<NonNullable<PluginContext["domains"]["library"]>["commands"]>["books"]["addVirtualBook"]
          >[0],
        ) => {
          if (
            !input ||
            typeof input.providerId !== "string" ||
            !input.providerId.trim() ||
            input.providerId.length > 256 ||
            typeof input.key !== "string" ||
            !input.key ||
            input.key.length > 8192 ||
            typeof input.title !== "string" ||
            (input.author !== undefined && typeof input.author !== "string")
          )
            throw new AppError("plugin/invalid-argument", "Invalid virtual book metadata");
          const binding = { pluginId: manifest.id, providerId: input.providerId, key: input.key };
          const metadata = { title: input.title, author: input.author };
          return lifecycle.storageWrite("library.addVirtualBook", () =>
            withVirtualBookBinding(binding, async () => {
              lifecycle.assertActive("library.addVirtualBook");
              const existingId = await afterLocalKVWrites(() => findVirtualBookId(binding));
              if (existingId) {
                const alive = await library.queries.books.get(existingId);
                lifecycle.assertActive("library.addVirtualBook");
                if (alive) {
                  if (alive.format !== "virtual")
                    throw new AppError("db/error", "Virtual binding points to a non-virtual book");
                  // A feed refreshed every hour on every device would otherwise
                  // send each of them the title it already has.
                  if (
                    alive.title !== metadata.title ||
                    (metadata.author !== undefined && (alive.author ?? "") !== metadata.author)
                  )
                    await library.commands!.books.updateVirtualBookTitle(existingId, metadata.title, metadata.author);
                  return { ...alive, title: metadata.title, author: metadata.author ?? alive.author };
                }
                await unbindVirtualBookDurably(existingId, binding);
              }
              lifecycle.assertActive("library.addVirtualBook");
              return library.commands!.books.addVirtualBook({ ...metadata, binding });
            }),
          );
        },
        bindVirtualBook: async (
          input: Parameters<
            NonNullable<NonNullable<PluginContext["domains"]["library"]>["commands"]>["books"]["bindVirtualBook"]
          >[0],
        ) => {
          if (
            !input ||
            typeof input.providerId !== "string" ||
            !input.providerId.trim() ||
            input.providerId.length > 256 ||
            typeof input.key !== "string" ||
            !input.key ||
            input.key.length > 8192 ||
            typeof input.bookId !== "string" ||
            !input.bookId.trim() ||
            input.bookId.length > 256
          )
            throw new AppError("plugin/invalid-argument", "Invalid virtual book binding");
          const binding = { pluginId: manifest.id, providerId: input.providerId, key: input.key };
          const { bookId } = input;
          return lifecycle.storageWrite("library.bindVirtualBook", () =>
            withVirtualBookBinding(binding, async () => {
              lifecycle.assertActive("library.bindVirtualBook");
              const existingId = await afterLocalKVWrites(() => findVirtualBookId(binding));
              if (existingId) {
                if (await library.queries.books.get(existingId)) return { bookId: existingId };
                await unbindVirtualBookDurably(existingId, binding);
              }
              lifecycle.assertActive("library.bindVirtualBook");
              return { bookId: await bindSyncedVirtualBook(binding, bookId) };
            }),
          );
        },
        removeVirtualBook: async (
          input: Parameters<
            NonNullable<NonNullable<PluginContext["domains"]["library"]>["commands"]>["books"]["removeVirtualBook"]
          >[0],
        ) => {
          const binding = { pluginId: manifest.id, providerId: String(input.providerId), key: String(input.key) };
          const expectedBookId = input.expectedBookId;
          await lifecycle.storageWrite("library.removeVirtualBook", () =>
            withVirtualBookBinding(binding, async () => {
              lifecycle.assertActive("library.removeVirtualBook");
              await removeOwnedVirtualBook(binding, library.commands!.books.remove, expectedBookId);
            }),
          );
        },
        invalidateVirtualBook: (input: { providerId: string; key: string }) =>
          invalidateOwnedVirtualBook(
            {
              pluginId: manifest.id,
              providerId: String(input.providerId),
              key: String(input.key),
            },
            library.queries.books.get,
            lifecycle.signal,
            operationActor,
          ),
      },
      tags: {
        rename: library.commands.tags.rename,
        remove: library.commands.tags.remove,
      },
      // The plugin contract's four collection commands, named one by one:
      // passing the host's object through would hand plugins every command
      // the host adds for itself (opening a collection is the shelf's own).
      collections: {
        create: library.commands.collections.create,
        rename: library.commands.collections.rename,
        remove: library.commands.collections.remove,
        assignBooks: library.commands.collections.assignBooks,
      },
    };
    ctx.domains.library.commands = guardMutationTree(
      commands,
      (operation) => lifecycle.assertActive(operation),
      "domains.library.commands",
    );
  }
  if (objectAccess.restricted) {
    const queryBooks = library.queries.books;
    const verifyBook = (operation: string) => (value: { id?: string } | null) => {
      if (value) objectAccess.assertReturnedBook(value.id, operation);
    };
    const verifyBookId = (operation: string) => (value: { bookId?: string } | null) => {
      if (value) objectAccess.assertReturnedBook(value.bookId, operation);
    };
    const commandPolicy = (
      commands: NonNullable<typeof library.commands>,
    ): RestrictedPolicy<NonNullable<PluginLibraryDomain["commands"]>> => {
      const commandBooks = commands.books;
      return {
        books: {
          prepareText: restricted.command((bookId, options, call) =>
            runFenced(
              objectAccess.beginBook(bookId, "library.commands.books.prepareText"),
              (access) => commandBooks.prepareTextFully(bookId, options, access.signal, access.isAllowed),
              { signals: [callSignal(call)] },
            ),
          ),
          importBook: restricted.deny,
          importResource: restricted.deny,
          editMetadata: restricted.command((bookId, patch) =>
            scopedCommand(
              bookId,
              "library.commands.books.editMetadata",
              () => commandBooks.editMetadata(bookId, patch),
              undefined,
              false,
            ),
          ),
          editFields: restricted.command((bookId, change) =>
            scopedCommand(
              bookId,
              "library.commands.books.editFields",
              () => commandBooks.editFields(bookId, change),
              undefined,
              false,
            ),
          ),
          // A book grant tags its one book; tagging across the shelf needs the whole library.
          changeTags: restricted.command((bookIds, change) => {
            const operation = "library.commands.books.changeTags";
            if (!Array.isArray(bookIds) || bookIds.length !== 1) throw pluginObjectAccessDenied(operation);
            return scopedCommand(
              bookIds[0]!,
              operation,
              () => commandBooks.changeTags(bookIds, change),
              undefined,
              false,
            );
          }),
          rate: restricted.command((bookId, rating) =>
            scopedCommand(
              bookId,
              "library.commands.books.rate",
              () => commandBooks.rate(bookId, rating),
              undefined,
              false,
            ),
          ),
          chooseCover: restricted.command((bookId, resourceId) =>
            scopedCommand(
              bookId,
              "library.commands.books.chooseCover",
              () => chooseBookCoverResource(resources, bookId, resourceId, operationActor, lifecycle.signal),
              undefined,
              false,
            ),
          ),
          resetCover: restricted.command((bookId) =>
            scopedCommand(
              bookId,
              "library.commands.books.resetCover",
              () => commandBooks.resetCover(bookId),
              undefined,
              false,
            ),
          ),
          setStarred: restricted.command((bookId, starred) =>
            scopedCommand(
              bookId,
              "library.commands.books.setStarred",
              () => commandBooks.setStarred(bookId, starred),
              undefined,
              false,
            ),
          ),
          remove: restricted.command((bookId) =>
            scopedCommand(
              bookId,
              "library.commands.books.remove",
              async () => {
                const [id] = await confirmBooks([bookId]);
                return commandBooks.remove(id!);
              },
              undefined,
              false,
            ),
          ),
          removeMany: restricted.deny,
          addVirtualBook: restricted.deny,
          bindVirtualBook: restricted.deny,
          removeVirtualBook: restricted.deny,
          invalidateVirtualBook: restricted.deny,
        },
        tags: {
          rename: restricted.deny,
          remove: restricted.deny,
        },
        collections: {
          create: restricted.deny,
          rename: restricted.deny,
          remove: restricted.deny,
          assignBooks: restricted.deny,
        },
      };
    };
    /** What a read of several books found, down to the ones the plugin was given. */
    const grantedBooks = <T extends { id: string }>(operation: string, read: () => Promise<T[]>): Promise<T[]> => {
      lifecycle.assertActive(operation);
      return runFenced(
        grantedBookAccess.mode === "book"
          ? objectAccess.beginBook(grantedBookAccess.bookId, operation)
          : objectAccess.beginCurrent(operation),
        async (access) => objectAccess.filterBooks(await lifecycle.read(operation, read, access.signal), currentBook()),
      );
    };
    ctx.domains.library = restrictSurface<PluginLibraryDomain>(lifecycle, "domains.library", {
      queries: {
        books: {
          list: restricted.read(() => grantedBooks("library.books.list", () => queryBooks.list())),
          listMetadata: restricted.read(async (query) => {
            const granted = await grantedBooks("library.books.listMetadata", async () =>
              (await queryBooks.listMetadata(query)).map((record) => ({ id: record.bookId, record })),
            );
            return granted.map(({ record }) => record);
          }),
          // Supported import formats describe the host, not a library object.
          listFormats: restricted.read(() =>
            lifecycle.read("library.books.listFormats", () => queryBooks.listFormats()),
          ),
          get: restricted.read((bookId) =>
            scopedRead(
              bookId,
              "library.books.get",
              () => queryBooks.get(bookId),
              undefined,
              verifyBook("library.books.get"),
            ),
          ),
          getToc: restricted.read((bookId) =>
            scopedRead(bookId, "library.books.getToc", () => queryBooks.getToc(bookId)),
          ),
          getMetadata: restricted.read((bookId) =>
            scopedRead(
              bookId,
              "library.books.getMetadata",
              () => queryBooks.getMetadata(bookId),
              undefined,
              verifyBookId("library.books.getMetadata"),
            ),
          ),
          getTextState: restricted.read((bookId) =>
            scopedRead(
              bookId,
              "library.books.getTextState",
              () => queryBooks.getTextState(bookId),
              undefined,
              verifyBookId("library.books.getTextState"),
            ),
          ),
          getContentState: restricted.read((bookId, options) =>
            scopedRead(
              bookId,
              "library.books.getContentState",
              (signal) => queryBooks.getContentState(bookId, signal),
              options,
              verifyBookId("library.books.getContentState"),
            ),
          ),
          getChapterText: restricted.read((bookId, chapterIndex) =>
            scopedRead(bookId, "library.books.getChapterText", () => queryBooks.getChapterText(bookId, chapterIndex)),
          ),
          getNavigationToc: restricted.read((bookId, options) =>
            scopedRead(
              bookId,
              "library.books.getNavigationToc",
              (signal) => queryBooks.getNavigationToc(bookId, signal),
              options,
              verifyBookId("library.books.getNavigationToc"),
            ),
          ),
          listNavigationTargets: restricted.read((input, options) =>
            scopedRead(
              input.bookId,
              "library.books.listNavigationTargets",
              (signal) => queryBooks.listNavigationTargets(input, signal),
              options,
              verifyBookId("library.books.listNavigationTargets"),
            ),
          ),
          searchLocations: restricted.read((input, options) =>
            scopedRead(
              input.bookId,
              "library.books.searchLocations",
              (signal) => queryBooks.searchLocations(input, signal),
              options,
              verifyBookId("library.books.searchLocations"),
            ),
          ),
          readRange: restricted.read((input, options) =>
            scopedRead(
              input.range.bookId,
              "library.books.readRange",
              (signal) => queryBooks.readRange(input, signal),
              options,
              (value) => objectAccess.assertReturnedBook(value.range.bookId, "library.books.readRange"),
            ),
          ),
          listReferences: restricted.read((input, options) =>
            scopedRead(
              input.bookId,
              "library.books.listReferences",
              (signal) => queryBooks.listReferences(input, signal),
              options,
              verifyBookId("library.books.listReferences"),
            ),
          ),
          listImages: restricted.read((input, options) =>
            scopedRead(
              input.bookId,
              "library.books.listImages",
              (signal) => queryBooks.listImages(input, signal),
              options,
              verifyBookId("library.books.listImages"),
            ),
          ),
          openImageResource: restricted.read((input) =>
            scopedRead(
              input.image.bookId,
              "library.books.openImageResource",
              (signal) => openBookImageResource(resources, input, signal),
              undefined,
              (value) => objectAccess.assertReturnedBook(value.image.image.bookId, "library.books.openImageResource"),
            ),
          ),
          readReference: restricted.read((input, options) =>
            scopedRead(
              input.reference.bookId,
              "library.books.readReference",
              (signal) => queryBooks.readReference(input, signal),
              options,
              (value) => objectAccess.assertReturnedBook(value.reference.bookId, "library.books.readReference"),
            ),
          ),
          searchText: restricted.read((input, options) => {
            if (!input?.bookId) throw pluginObjectAccessDenied("library.books.searchText");
            return scopedRead(
              input.bookId,
              "library.books.searchText",
              (signal) => queryBooks.searchText(input, signal),
              options,
              (hits) => {
                for (const hit of hits) objectAccess.assertReturnedBook(hit.bookId, "library.books.searchText");
              },
            );
          }),
        },
        // Tags describe the whole shelf.
        tags: {
          list: restricted.deny,
        },
        collections: {
          list: restricted.deny,
          booksIn: restricted.deny,
        },
      },
      events: {
        subscribe: restricted.deny,
        observeInvalidation: restricted.deny,
      },
      commands: library.commands ? commandPolicy(library.commands) : restricted.absent,
    });
  }
}
