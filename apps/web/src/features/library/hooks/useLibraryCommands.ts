import { useCallback, useState } from "react";
import { useSetAtom, useStore } from "jotai";
import { useToast } from "@read-aware/ui";
import { userDomain } from "@/domain";
import { useTranslation } from "@/i18n";
import type { BookMetadataPatch, Collection, LibraryBook } from "../lib/library-types";
import { OptimisticEdits, type Revert } from "../lib/optimistic-edits";
import {
  libraryBooksAtom,
  libraryCollectionsAtom,
  patchBook,
  patchBooks,
  removeBooks,
  sortCollections,
} from "../state/library-store";

type LibraryCommandOptions = {
  reportError: (error: unknown) => void;
  /**
   * Full reload: after a failed optimistic write is put back here, the
   * store's own state. Its failure is reported by the store, and the shelf
   * keeps what was put back.
   */
  reload: () => Promise<void>;
  /** Read one book again; its failure is reported by the store. */
  refreshBook: (bookId: string) => Promise<void>;
};

type BookNames = { title: string; author: string };
const sameNames = (a: BookNames, b: BookNames) => a.title === b.title && a.author === b.author;
const sameValue = <V>(a: V, b: V) => a === b;

/**
 * User commands on the shelf: star, metadata edits, removal, collections.
 * Each applies optimistically to the store and rolls back (or reloads) when
 * the domain write fails, so the shelf never shows a change that did not stick.
 *
 * A book's star, title and author and collection, and a collection's name, can
 * be edited again before the store answers, and the answers can come in any
 * order: once none of its edits is on its way, the value goes back to the
 * newest one the store kept, unless a read of the store replaced what the
 * edits showed meanwhile, and is read again (`OptimisticEdits`). What a failed
 * write is put back to does not wait for that read, which can fail too.
 */
export function useLibraryCommands({ reportError, reload, refreshBook }: LibraryCommandOptions) {
  const atoms = useStore();
  const setBooks = useSetAtom(libraryBooksAtom);
  const setCollections = useSetAtom(libraryCollectionsAtom);
  const { toast } = useToast();
  const { t } = useTranslation("shelf");
  const [starEdits] = useState(() => new OptimisticEdits<boolean>((a, b) => a === b));
  const [nameEdits] = useState(() => new OptimisticEdits<BookNames>(sameNames));
  const [bookCollectionEdits] = useState(() => new OptimisticEdits<string | null>(sameValue));
  const [collectionNameEdits] = useState(() => new OptimisticEdits<string>(sameValue));

  /** Put a book's edited value back where the edits left it showing, then read the book again. */
  const revertBook = useCallback(
    <V>(
      bookId: string,
      revert: Revert<V> | null,
      read: (book: LibraryBook) => V,
      same: (a: V, b: V) => boolean,
      write: (value: V) => Partial<LibraryBook>,
    ) => {
      if (!revert) return;
      setBooks((current) =>
        patchBook(current, bookId, (book) => (same(read(book), revert.from) ? { ...book, ...write(revert.to) } : book)),
      );
      // What was put back is the newest value known here; the store may have newer.
      void refreshBook(bookId);
    },
    [refreshBook, setBooks],
  );

  const handleCreateCollection = useCallback(
    async (name: string): Promise<Collection | null> => {
      try {
        const collection: Collection = {
          ...(await userDomain.library.commands.collections.create(name)),
          lastOpenedAt: null,
        };
        setCollections((current) => sortCollections([...current, collection]));
        return collection;
      } catch (error) {
        reportError(error);
        return null;
      }
    },
    [reportError, setCollections],
  );

  const handleRenameCollection = useCallback(
    (id: string, name: string) => {
      const trimmed = name.trim();
      const shown = atoms.get(libraryCollectionsAtom).find((c) => c.id === id);
      if (!trimmed || !shown) return;
      const rename = (from: string, to: string) =>
        setCollections((current) =>
          sortCollections(current.map((c) => (c.id === id && c.name === from ? { ...c, name: to } : c))),
        );
      const edit = collectionNameEdits.begin(id, shown.name, trimmed);
      rename(shown.name, trimmed);
      const settle = (stored: boolean) => {
        const revert = edit.settle(stored);
        if (!revert) return;
        rename(revert.from, revert.to);
        void reload();
      };
      void userDomain.library.commands.collections.rename(id, trimmed).then(
        () => settle(true),
        (error: unknown) => {
          reportError(error);
          settle(false);
        },
      );
    },
    [atoms, collectionNameEdits, reload, reportError, setCollections],
  );

  /** Opening a collection is recorded like opening a book: it moves the collection forward on the shelf. */
  const handleOpenCollection = useCallback(
    (id: string) => {
      const previous = { lastOpenedAt: null as string | null };
      setCollections((current) =>
        current.map((c) => {
          if (c.id !== id) return c;
          previous.lastOpenedAt = c.lastOpenedAt;
          return { ...c, lastOpenedAt: new Date().toISOString() };
        }),
      );
      void userDomain.library.commands.collections.open(id).catch((error) => {
        setCollections((current) =>
          current.map((c) => (c.id === id ? { ...c, lastOpenedAt: previous.lastOpenedAt } : c)),
        );
        reportError(error);
      });
    },
    [reportError, setCollections],
  );

  const handleDeleteCollection = useCallback(
    (id: string) => {
      const collection = atoms.get(libraryCollectionsAtom).find((c) => c.id === id);
      const members = new Set(
        atoms
          .get(libraryBooksAtom)
          .filter((book) => book.collectionId === id)
          .map((book) => book.id),
      );
      setCollections((current) => current.filter((c) => c.id !== id));
      setBooks((current) => current.map((book) => (book.collectionId === id ? { ...book, collectionId: null } : book)));
      void userDomain.library.commands.collections.remove(id).catch((error: unknown) => {
        reportError(error);
        // The store still has the collection with its books: so does the
        // shelf again, unless a read of the store put them back meanwhile.
        if (collection)
          setCollections((current) =>
            current.some((c) => c.id === id) ? current : sortCollections([...current, collection]),
          );
        setBooks((current) =>
          current.map((book) => (members.has(book.id) && !book.collectionId ? { ...book, collectionId: id } : book)),
        );
        void reload();
      });
    },
    [atoms, reload, reportError, setBooks, setCollections],
  );

  const handleSetBooksCollection = useCallback(
    (ids: string[], collectionId: string | null) => {
      if (ids.length === 0) return;
      const shown = new Map(atoms.get(libraryBooksAtom).map((book) => [book.id, book.collectionId ?? null]));
      const edits = ids.flatMap((bookId) =>
        shown.has(bookId)
          ? [{ bookId, edit: bookCollectionEdits.begin(bookId, shown.get(bookId)!, collectionId) }]
          : [],
      );
      setBooks((current) => patchBooks(current, ids, { collectionId }));
      const settle = (stored: boolean) => {
        const reverts = edits.flatMap(({ bookId, edit }) => {
          const revert = edit.settle(stored);
          return revert ? [{ bookId, revert }] : [];
        });
        if (reverts.length === 0) return;
        setBooks((current) =>
          reverts.reduce(
            (books, { bookId, revert }) =>
              patchBook(books, bookId, (book) =>
                (book.collectionId ?? null) === revert.from ? { ...book, collectionId: revert.to } : book,
              ),
            current,
          ),
        );
        void reload();
      };
      void userDomain.library.commands.collections.assignBooks(ids, collectionId).then(
        () => settle(true),
        (error: unknown) => {
          reportError(error);
          settle(false);
        },
      );
    },
    [atoms, bookCollectionEdits, reload, reportError, setBooks],
  );

  const handleToggleStar = useCallback(
    (book: LibraryBook) => {
      const starred = !!book.starred;
      const edit = starEdits.begin(book.id, starred, !starred);
      setBooks((current) => patchBook(current, book.id, { starred: !starred }));
      const settle = (stored: boolean) =>
        revertBook(
          book.id,
          edit.settle(stored),
          (shown) => !!shown.starred,
          (a, b) => a === b,
          (value) => ({ starred: value }),
        );
      void userDomain.library.commands.books.setStarred(book.id, !starred).then(
        () => settle(true),
        (error: unknown) => {
          reportError(error);
          settle(false);
        },
      );
    },
    [reportError, revertBook, setBooks, starEdits],
  );

  const handleUpdateBookMetadata = useCallback(
    (book: LibraryBook, patch: BookMetadataPatch) => {
      const names = { title: patch.title?.trim() || book.title, author: patch.author?.trim() || book.author };
      if (sameNames(names, book)) return;

      const edit = nameEdits.begin(book.id, { title: book.title, author: book.author }, names);
      setBooks((current) => patchBook(current, book.id, names));
      const settle = (stored: boolean) =>
        revertBook(
          book.id,
          edit.settle(stored),
          (shown) => ({ title: shown.title, author: shown.author }),
          sameNames,
          (value) => value,
        );
      void userDomain.library.commands.books.editMetadata(book.id, names).then(
        () => settle(true),
        (error: unknown) => {
          reportError(error);
          settle(false);
        },
      );
    },
    [nameEdits, reportError, revertBook, setBooks],
  );

  const removeBooksById = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      // One book or many, the removal's receipt tells a removal that failed
      // from a committed one whose file release did not finish; the
      // single-book command throws for both. Each book's extracted text goes
      // with it on `book-removed` (book-text-store.ts), whichever path removed it.
      void userDomain.library.commands.books
        .removeMany(ids)
        .then((receipt) => {
          setBooks((current) => removeBooks(current, ids));
          // The books are gone; what did not finish is the cleanup after
          // them, which the receipt's error code says why (the store logged it).
          if (receipt.files.status === "pending")
            toast({ variant: "destructive", description: t("removeBooks.cleanupPending", { count: ids.length }) });
        })
        .catch(reportError);
    },
    [reportError, setBooks, t, toast],
  );

  const handleRemoveBook = useCallback((book: LibraryBook) => removeBooksById([book.id]), [removeBooksById]);

  return {
    handleCreateCollection,
    handleRenameCollection,
    handleOpenCollection,
    handleDeleteCollection,
    handleSetBooksCollection,
    handleToggleStar,
    handleUpdateBookMetadata,
    handleRemoveBook,
    handleRemoveMany: removeBooksById,
  };
}
