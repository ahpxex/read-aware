import type { LibraryBook } from "./library-types";

/** The files behind the books of a shelf, for the duplicate check that needs no store: same name, same size. */
export class KnownFiles {
  private readonly books = new Map<string, LibraryBook>();

  constructor(books: readonly LibraryBook[]) {
    for (const book of books) this.add(book);
  }

  add(book: LibraryBook): void {
    const key = fileKey(book.fileName, book.fileSize);
    if (!this.books.has(key)) this.books.set(key, book);
  }

  find(fileName: string, fileSize: number): LibraryBook | undefined {
    return this.books.get(fileKey(fileName, fileSize));
  }
}

const fileKey = (name: string, size: number) => `${size}/${name}`;

/** What a running import changed on the shelf since it was last shown. */
export type ShelfLanding = {
  /** Newest first, as the shelf's list wants them. */
  landed: LibraryBook[];
  /** The book being copied, holding its slot. */
  pending: LibraryBook | null;
  /** Sources done with since the last time, imported or not. */
  settled: number;
};

/** Between two updates of the shelf during an import. */
const LANDING_INTERVAL_MS = 300;

/**
 * Shows an import on the shelf. A change shows at once when the shelf has been
 * left alone for a moment, so a single book appears as it always did; a folder
 * of thousands, whose books land tens of times a second, updates the shelf a
 * few times a second instead of sorting it again for each of them.
 */
export class ImportShelf {
  private landed: LibraryBook[] = [];
  private pending: LibraryBook | null = null;
  private settled = 0;
  private shownAt = Number.NEGATIVE_INFINITY;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly show: (landing: ShelfLanding) => void) {}

  copying(placeholder: LibraryBook): void {
    this.pending = placeholder;
    this.changed();
  }

  /** A source is through; `book` when it became a new one. */
  settle(book?: LibraryBook): void {
    this.pending = null;
    this.settled += 1;
    if (book) this.landed.unshift(book);
    this.changed();
  }

  /** Shows what has not been shown yet, now. */
  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const landing = { landed: this.landed, pending: this.pending, settled: this.settled };
    this.landed = [];
    this.settled = 0;
    this.shownAt = performance.now();
    this.show(landing);
  }

  private changed(): void {
    if (this.timer !== undefined) return;
    const wait = this.shownAt + LANDING_INTERVAL_MS - performance.now();
    if (wait <= 0) this.flush();
    else this.timer = setTimeout(() => this.flush(), wait);
  }
}
