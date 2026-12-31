/**
 * Keeps one Markdown file per book in the reader's folder: which books to look
 * at, which file is a book's, and whether it may be written now. Other
 * programs, the reader and the reader's other devices write there too, so:
 *
 * - only files with this plugin's comments are ever written, and of those only
 *   the part between them (region.ts);
 * - a file the reader wrote in between is left alone and named on the page;
 * - a file they deleted stays deleted until the book has something new;
 * - no file is ever deleted here.
 *
 * It runs one book after another and remembers what is left, so a disk that
 * goes away or a closed app costs nothing but time.
 */
import type { PluginAnnotationsDomain, PluginHostServices } from "@read-aware/plugin-types";
import { readRegion, writeRegion, type Region } from "./region";

type Folders = NonNullable<PluginHostServices["folders"]>;
export type PluginFolderRef = Awaited<ReturnType<Folders["list"]>>[number];
export type PluginFolderText = NonNullable<Awaited<ReturnType<Folders["readText"]>>>;
export type ResourceDirectoryPage = Awaited<ReturnType<Folders["entries"]>>;
export type BookNotesDocument = NonNullable<
  Awaited<ReturnType<NonNullable<PluginAnnotationsDomain["queries"]["document"]>>>
>;

/** What this device last did about one book. */
export type BookRecord = {
  path: string;
  /** The revision this device last wrote or found there; empty when the file is to be looked at anew. */
  notes: string;
  size: number;
  title: string;
  author: string;
  /** The reader changed the file's kept part, and newer notes wait outside. */
  edited: boolean;
};

export type Progress = {
  folder: string;
  /** Where the library's changes were read up to. */
  cursor: string | null;
  /** Books still to be looked at. */
  pending: string[];
  writtenAt: number | null;
};

/** The host, as this plugin uses it. */
export type KeeperPort = {
  folders(): Promise<PluginFolderRef[]>;
  choose(replaces: string | null): Promise<PluginFolderRef | null>;
  entries(folder: string, relativePath: string, cursor: string | null): Promise<ResourceDirectoryPage>;
  read(folder: string, path: string): Promise<PluginFolderText | null>;
  write(folder: string, path: string, text: string, expected: string | null): Promise<{ size: number }>;
  document(bookId: string): Promise<BookNotesDocument | null>;
  documentBooks(): Promise<string[]>;
  book(bookId: string): Promise<{ title: string; author?: string } | null>;
  openChanges(): Promise<string>;
  /** Books whose notes changed (`null` for one that cannot be told) and books changed in another way. */
  readChanges(cursor: string): Promise<{ notes: (string | null)[]; books: string[]; cursor: string; hasMore: boolean }>;
  loadRecords(): Promise<Map<string, BookRecord>>;
  saveRecord(bookId: string, record: BookRecord | null): Promise<void>;
  loadProgress(): Promise<Progress | null>;
  saveProgress(progress: Progress): Promise<void>;
  /** The line for whoever opens a file's source, in the app's language. */
  hint(): string;
  now(): number;
  warn(event: string, code: string): void;
};

export type KeeperState = {
  folder: PluginFolderRef | null;
  /** The books being gone through, while there are any. */
  running: { done: number; total: number } | null;
  /** Books with a file in the folder. */
  books: number;
  /** Files with newer notes waiting because the reader changed them. */
  edited: string[];
  writtenAt: number | null;
  /** Whether the reader's notes were looked through for this folder yet. */
  looked: boolean;
  /** Why the last run did not finish. */
  problem: string | null;
};

type Entry = { name: string; path: string; size: number };

const FILE_CHANGED = "plugin/folder-file-changed";
/** The folder itself is out of reach: no other book will fare better. */
const FOLDER_CODES = new Set(["plugin/folder-unavailable", "plugin/folder-taken-back", "fs/no-space", "fs/permission"]);
const ATTEMPTS = 4;
const MAX_LISTED = 20_000;
/** A renamed file is looked for by its contents, in files of a size a book's notes can have. */
const MAX_SEARCHED = 5000;
const SEARCHED_BYTES = { min: 100, max: 2 * 1024 * 1024 };
/** How often the list of what is left is written down during a long run. */
const SAVE_EVERY = 20;

export const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "plugin/failed";
};

/** Two names one file system takes for the same. */
const nameKey = (name: string) => name.normalize("NFC").toLowerCase();
const stemOf = (filename: string) => filename.replace(/\.md$/i, "");

export class NotesKeeper {
  private records = new Map<string, BookRecord>();
  private progress: Progress | null = null;
  private folder: PluginFolderRef | null = null;
  private running: KeeperState["running"] = null;
  private problem: string | null = null;
  private loaded: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /** The folder's Markdown files, listed once a run. */
  private listing: Entry[] | null = null;
  private disposed = false;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly port: KeeperPort) {}

  state(): KeeperState {
    const records = this.folder ? [...this.records.values()] : [];
    return {
      folder: this.folder,
      running: this.running,
      books: records.filter((record) => record.path).length,
      edited: records.filter((record) => record.edited).map((record) => record.path),
      writtenAt: this.progress?.writtenAt ?? null,
      looked: (this.progress?.cursor ?? null) !== null,
      problem: this.problem,
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }

  /** What the folder is now, without touching a file. */
  look(): Promise<void> {
    return this.enqueue(async () => {
      await this.locateFolder();
    });
  }

  /** The reader shows the folder. Every book is then looked at again. Resolves before the files are written. */
  async choose(): Promise<{ cancelled: boolean }> {
    const folder = await this.port.choose(this.folder?.id ?? null);
    if (!folder) return { cancelled: true };
    await this.enqueue(async () => {
      this.folder = folder;
      await this.startOver();
    });
    return { cancelled: false };
  }

  /** Bring the files up to date with everything that changed since the last run. */
  run(): Promise<void> {
    return this.enqueue(async () => {
      if (!(await this.locateFolder()) || this.folder!.state !== "available") return;
      this.listing = null;
      try {
        await this.gather();
        await this.work();
      } catch (error) {
        this.fail("update-stopped", error);
      }
    });
  }

  /** The files the reader changed stay theirs; the newest notes of those books go to a file of their own. */
  writeAnew(): Promise<void> {
    return this.enqueue(async () => {
      if (!(await this.locateFolder())) return;
      this.listing = null;
      this.problem = null;
      for (const [bookId, record] of [...this.records]) {
        if (!record.edited) continue;
        try {
          const document = await this.port.document(bookId);
          if (document) await this.create(bookId, document);
          else await this.remember(bookId, null);
        } catch (error) {
          this.fail("write-anew-failed", error);
          if (FOLDER_CODES.has(codeOf(error))) break;
        }
      }
      await this.save(this.progress!);
    });
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(async () => {
      if (this.disposed) return;
      await this.load();
      try {
        await task();
      } finally {
        this.changed();
      }
    });
    // The chain goes on after a failure, which `run` hands to whoever asked.
    this.queue = run.catch(() => undefined);
    return run;
  }

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      this.records = await this.port.loadRecords();
      this.progress = await this.port.loadProgress();
    })().catch((error: unknown) => {
      this.loaded = null;
      throw error;
    });
    return this.loaded;
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  private fail(event: string, error: unknown): void {
    this.problem = codeOf(error);
    this.port.warn(event, this.problem);
  }

  private async locateFolder(): Promise<boolean> {
    this.folder = (await this.port.folders())[0] ?? null;
    if (!this.folder) {
      this.problem = null;
      return false;
    }
    if (this.progress?.folder !== this.folder.id) await this.startOver();
    return true;
  }

  /** Another folder, or the same one elsewhere: what is known of the files may no longer hold. */
  private async startOver(): Promise<void> {
    this.listing = null;
    this.problem = null;
    for (const [bookId, record] of this.records) await this.remember(bookId, { ...record, notes: "", edited: false });
    await this.save({ folder: this.folder!.id, cursor: null, pending: [], writtenAt: null });
  }

  private async save(progress: Progress): Promise<void> {
    await this.port.saveProgress(progress);
    this.progress = progress;
  }

  private async remember(bookId: string, record: BookRecord | null): Promise<void> {
    await this.port.saveRecord(bookId, record);
    if (record) this.records.set(bookId, record);
    else this.records.delete(bookId);
  }

  /** Adds what changed since the last run to the books still to be looked at. */
  private async gather(): Promise<void> {
    const pending = new Set(this.progress!.pending);
    let cursor = this.progress!.cursor;
    let everything = cursor === null;
    // Opened before the books are listed: a change in between is seen twice, not missed.
    if (cursor !== null) {
      try {
        const touched = new Set<string>();
        for (let more = true; more; ) {
          const page = await this.port.readChanges(cursor);
          for (const bookId of page.notes) {
            if (bookId === null) everything = true;
            else pending.add(bookId);
          }
          for (const bookId of page.books) touched.add(bookId);
          cursor = page.cursor;
          more = page.hasMore;
        }
        for (const bookId of touched) if (!pending.has(bookId) && (await this.renamed(bookId))) pending.add(bookId);
      } catch (error) {
        if (!codeOf(error).startsWith("changes/")) throw error;
        // The history was cut or replaced (a restore): begin from what there is.
        cursor = null;
        everything = true;
      }
    }
    cursor ??= await this.port.openChanges();
    if (everything)
      for (const bookId of [...(await this.port.documentBooks()), ...this.records.keys()]) pending.add(bookId);
    await this.save({ ...this.progress!, cursor, pending: [...pending] });
  }

  /** Reading a book changes it at every page; only its name is part of the notes. */
  private async renamed(bookId: string): Promise<boolean> {
    const record = this.records.get(bookId);
    if (!record) return false;
    const book = await this.port.book(bookId);
    return !book || book.title !== record.title || (book.author ?? "") !== record.author;
  }

  private async work(): Promise<void> {
    const queue = this.progress!.pending;
    const failed: string[] = [];
    this.problem = null;
    const left = (from: number) => this.save({ ...this.progress!, pending: [...failed, ...queue.slice(from)] });
    if (queue.length === 0) return;
    this.running = { done: 0, total: queue.length };
    this.changed();
    try {
      for (let index = 0; index < queue.length; index++) {
        if (this.disposed) return;
        const bookId = queue[index]!;
        try {
          await this.update(bookId);
        } catch (error) {
          failed.push(bookId);
          // A file that is being written by someone right now is only for later.
          if (codeOf(error) !== FILE_CHANGED) this.fail("book-failed", error);
          if (FOLDER_CODES.has(codeOf(error))) {
            this.folder = (await this.port.folders())[0] ?? null;
            await left(index + 1);
            return;
          }
        }
        this.running = { done: index + 1, total: queue.length };
        this.changed();
        if ((index + 1) % SAVE_EVERY === 0) await left(index + 1);
      }
      await left(queue.length);
    } finally {
      this.running = null;
    }
  }

  private async update(bookId: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      const document = await this.port.document(bookId);
      // The book left the library; what was written about it stays with the reader.
      if (!document) {
        if (this.records.has(bookId)) await this.remember(bookId, null);
        return;
      }
      const record = this.records.get(bookId);
      if (!record && !hasNotes(document)) return;
      try {
        return await this.bring(bookId, document, record);
      } catch (error) {
        // Someone wrote the file in between: look at what it is now.
        if (codeOf(error) !== FILE_CHANGED || attempt === ATTEMPTS) throw error;
        this.listing = null;
      }
    }
  }

  private async bring(bookId: string, document: BookNotesDocument, record: BookRecord | undefined): Promise<void> {
    const found = await this.find(bookId, document, record);
    if (!found) {
      // Nothing there and nothing to say: a file with only a title is no use to anyone.
      if (!hasNotes(document)) return this.remember(bookId, null);
      // They deleted it, and nothing is new since.
      if (record?.notes && record.notes === document.revision) return;
      return this.create(bookId, document);
    }
    const { path, file, region } = found;
    const known = record?.notes ?? "";
    if (!region?.intact) {
      const written = region?.meta.notes ?? known;
      const edited = written !== document.revision;
      return this.remember(bookId, { ...recordOf(document, path, file.size), notes: written, edited });
    }
    const current = region.meta.notes === document.revision;
    // The other way round, this device has not heard yet of what another one wrote.
    const ahead = !current && known === document.revision;
    if (ahead || (current && (region.meta.chapters || !document.chapters)))
      return this.settle(bookId, recordOf(document, path, file.size), record);
    await this.write(bookId, document, path, file.revision, region);
  }

  /** The book's file: where it was, or where the reader took it. */
  private async find(
    bookId: string,
    document: BookNotesDocument,
    record: BookRecord | undefined,
  ): Promise<{ path: string; file: PluginFolderText; region: Region | null } | null> {
    const folder = this.folder!.id;
    if (record?.path) {
      const file = await this.port.read(folder, record.path);
      const region = file && readRegion(file.text);
      // Without its comments the file is one the reader took over, unless the folder is another by now.
      if (file && (region ? region.meta.book === bookId : record.notes)) return { path: record.path, file, region };
    }
    const files = await this.files();
    const names = [document.filename, record?.path.split("/").pop() ?? ""].filter(Boolean).map(stemOf).map(nameKey);
    const named = files.filter((entry) => {
      const stem = nameKey(stemOf(entry.name));
      return names.some(
        (name) => stem === name || (stem.startsWith(`${name} `) && /^\d+$/.test(stem.slice(name.length + 1))),
      );
    });
    // Reading the whole folder is for the one case names cannot settle: a file that was here and is not.
    const searched = record?.notes
      ? files
          .filter((entry) => !named.includes(entry))
          .filter((entry) => entry.size >= SEARCHED_BYTES.min && entry.size <= SEARCHED_BYTES.max)
          .sort((a, b) => Number(b.size === record.size) - Number(a.size === record.size))
          .slice(0, MAX_SEARCHED)
      : [];
    let edited: { path: string; file: PluginFolderText; region: Region } | null = null;
    for (const entry of [...named, ...searched]) {
      const file = await this.port.read(folder, entry.path);
      const region = file && readRegion(file.text);
      if (!region || region.meta.book !== bookId) continue;
      const hit = { path: entry.path, file, region };
      if (region.intact) return hit;
      edited ??= hit;
    }
    return edited;
  }

  private async files(): Promise<Entry[]> {
    if (this.listing) return this.listing;
    const files: Entry[] = [];
    const directories = [""];
    for (let index = 0; index < directories.length && files.length < MAX_LISTED; index++) {
      for (let cursor: string | null = null, more = true; more; ) {
        const page: ResourceDirectoryPage = await this.port.entries(this.folder!.id, directories[index]!, cursor);
        for (const entry of page.entries) {
          if (entry.kind === "directory") directories.push(entry.relativePath);
          else if (/\.md$/i.test(entry.name))
            files.push({ name: entry.name, path: entry.relativePath, size: entry.size ?? 0 });
        }
        cursor = page.nextCursor;
        more = cursor !== null && files.length < MAX_LISTED;
      }
    }
    this.listing = files;
    return files;
  }

  /** A file of its own under the book's name; one that is taken gets a number. */
  private async create(bookId: string, document: BookNotesDocument): Promise<void> {
    const taken = new Set(
      (await this.files()).filter((entry) => !entry.path.includes("/")).map((entry) => nameKey(entry.name)),
    );
    const stem = stemOf(document.filename);
    for (let number = 1; ; number++) {
      const path = number === 1 ? `${stem}.md` : `${stem} ${number}.md`;
      if (taken.has(nameKey(path))) continue;
      return this.write(bookId, document, path, null, null);
    }
  }

  private async write(
    bookId: string,
    document: BookNotesDocument,
    path: string,
    expected: string | null,
    around: Region | null,
  ): Promise<void> {
    const meta = { book: bookId, notes: document.revision, chapters: document.chapters };
    const text = writeRegion(around, document.text, meta, this.port.hint());
    const { size } = await this.port.write(this.folder!.id, path, text, expected);
    if (expected === null) this.listing?.push({ name: path, path, size });
    await this.remember(bookId, recordOf(document, path, size));
    this.progress = { ...this.progress!, writtenAt: this.port.now() };
  }

  private async settle(bookId: string, next: BookRecord, previous: BookRecord | undefined): Promise<void> {
    if (JSON.stringify(next) !== JSON.stringify(previous)) await this.remember(bookId, next);
  }
}

const hasNotes = (document: BookNotesDocument) => document.highlights + document.notes + document.questions > 0;

const recordOf = (document: BookNotesDocument, path: string, size: number): BookRecord => ({
  path,
  notes: document.revision,
  size,
  title: document.title,
  author: document.author ?? "",
  edited: false,
});
