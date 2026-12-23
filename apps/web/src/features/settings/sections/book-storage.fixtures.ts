import type { BookStorage, BookStorageLocation } from "@/platform/book-storage";

/** Book storage as the native side reports it: by default books in the data folder, nothing to move. */
export function bookStorage(
  location: Partial<BookStorageLocation> = {},
  progress: Partial<Omit<BookStorage, "location">> = {},
): BookStorage {
  return {
    location: {
      folder: null,
      reachable: true,
      books: 0,
      bytes: 0,
      waitingBooks: 0,
      waitingBytes: 0,
      unreachableBooks: 0,
      unreachableFolder: null,
      paused: false,
      ...location,
    },
    moving: false,
    copiedBytes: 0,
    problem: null,
    ...progress,
  };
}
