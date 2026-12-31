/** The files of a folder others write in too: what is written, and what is left alone. */
import { beforeEach, expect, test } from "bun:test";
import { type BookNotesDocument, type BookRecord, type KeeperPort, NotesKeeper, type Progress } from "./keeper";
import { readRegion } from "./region";

type File = { text: string; revision: string };
const coded = (code: string) => Object.assign(new Error(code), { code });

/** One device: its library, its plugin storage, and the folder it was handed. */
class Device implements KeeperPort {
  books = new Map<string, BookNotesDocument>();
  records = new Map<string, BookRecord>();
  progress: Progress | null = null;
  notices: { notes: (string | null)[]; books: string[] } = { notes: [], books: [] };
  expired = false;
  folder: { id: string; name: string; state: "available" | "missing" } | null = null;
  next = "folder-1";
  writes: string[] = [];
  reads: string[] = [];
  warned: string[] = [];
  failing: ((path: string) => string | null) | null = null;
  /** Someone else writes just before this device does. */
  before: ((path: string) => void) | null = null;

  constructor(readonly files: Map<string, File>) {}

  put(bookId: string, notes: number, over: Partial<BookNotesDocument> = {}) {
    const title = over.title ?? bookId;
    this.books.set(bookId, {
      bookId,
      title,
      author: null,
      filename: `${title}.md`,
      text: `# ${title}\n\n${Array.from({ length: notes }, (_, index) => `> passage ${index + 1}`).join("\n\n")}\n`,
      revision: `${title}:${notes}`,
      chapters: true,
      highlights: notes,
      notes: 0,
      questions: 0,
      ...over,
    });
    this.notices.notes.push(bookId);
  }

  folders = async () => (this.folder ? [{ ...this.folder }] : []);
  choose = async (replaces: string | null) => {
    if (!this.next) return null;
    this.folder = { id: replaces ?? this.next, name: "Vault", state: "available" };
    return { ...this.folder };
  };
  entries: KeeperPort["entries"] = async (_folder, relativePath) => {
    this.reach();
    const prefix = relativePath ? `${relativePath}/` : "";
    const inside = [...this.files].filter(([path]) => path.startsWith(prefix));
    const names = new Map<string, number | null>();
    for (const [path, file] of inside) {
      const [name, ...rest] = path.slice(prefix.length).split("/");
      names.set(name!, rest.length ? null : file.text.length);
    }
    return {
      entries: [...names].map(([name, size]) => ({
        name,
        relativePath: prefix + name,
        kind: size === null ? ("directory" as const) : ("file" as const),
        size,
        modifiedAt: null,
      })),
      nextCursor: null,
      omittedCount: 0,
    };
  };
  read: KeeperPort["read"] = async (_folder, path) => {
    this.reach();
    this.reads.push(path);
    const file = this.files.get(path);
    return file ? { ...file, size: file.text.length } : null;
  };
  write: KeeperPort["write"] = async (_folder, path, text, expected) => {
    this.reach();
    const code = this.failing?.(path);
    if (code) throw coded(code);
    this.before?.(path);
    if ((this.files.get(path)?.revision ?? null) !== expected) throw coded("plugin/folder-file-changed");
    save(this.files, path, text);
    this.writes.push(path);
    return { size: text.length };
  };
  document = async (bookId: string) => this.books.get(bookId) ?? null;
  documentBooks = async () => [...this.books.values()].filter((book) => book.highlights).map((book) => book.bookId);
  book = async (bookId: string) => {
    const book = this.books.get(bookId);
    return book ? { title: book.title, ...(book.author && { author: book.author }) } : null;
  };
  openChanges = async () => {
    this.notices = { notes: [], books: [] };
    this.expired = false;
    return "cursor";
  };
  readChanges = async () => {
    if (this.expired) throw coded("changes/cursor-expired");
    const page = { ...this.notices, cursor: "cursor", hasMore: false };
    this.notices = { notes: [], books: [] };
    return page;
  };
  loadRecords = async () => new Map(structuredClone([...this.records]));
  saveRecord = async (bookId: string, record: BookRecord | null) => {
    if (record) this.records.set(bookId, structuredClone(record));
    else this.records.delete(bookId);
  };
  loadProgress = async () => structuredClone(this.progress);
  saveProgress = async (progress: Progress) => void (this.progress = structuredClone(progress));
  hint = () => "hint";
  now = () => 1000;
  warn = (event: string, code: string) => void this.warned.push(`${event} ${code}`);
  private reach() {
    if (this.folder?.state !== "available") throw coded("plugin/folder-unavailable");
  }
}

let stamp = 0;
const save = (files: Map<string, File>, path: string, text: string) =>
  void files.set(path, { text, revision: `r${++stamp}` });

let files: Map<string, File>, device: Device, keeper: NotesKeeper;
const text = (path: string) => files.get(path)!.text;
const edit = (path: string, change: (text: string) => string) => save(files, path, change(text(path)));
const paths = () => [...files.keys()].sort();
beforeEach(() => {
  files = new Map();
  device = new Device(files);
  keeper = new NotesKeeper(device);
});
async function filled() {
  device.put("Walden", 1);
  device.put("Emma", 2);
  device.put("Untouched", 0);
  await keeper.choose();
  await keeper.run();
}

test("without a folder nothing is read or written", async () => {
  device.put("Walden", 1);
  await keeper.run();
  expect(paths()).toEqual([]);
  expect(keeper.state()).toMatchObject({ folder: null, books: 0, problem: null });
  device.next = "";
  expect(await keeper.choose()).toEqual({ cancelled: true });
});

test("a folder gets a file for each book with notes, and later only what changed", async () => {
  await filled();
  expect(paths()).toEqual(["Emma.md", "Walden.md"]);
  expect(text("Emma.md")).toContain("> passage 2");
  expect(keeper.state()).toMatchObject({ books: 2, edited: [], writtenAt: 1000, problem: null, running: null });

  device.writes = [];
  await keeper.run();
  device.put("Walden", 2);
  await keeper.run();
  expect(device.writes).toEqual(["Walden.md"]);
  expect(text("Walden.md")).toContain("> passage 2");

  // The next start knows all of it.
  device.writes = [];
  device.reads = [];
  keeper = new NotesKeeper(device);
  await keeper.run();
  expect(device.reads).toEqual([]);
  expect(keeper.state().books).toBe(2);
});

test("what the reader writes around the notes stays, wherever they take the file", async () => {
  await filled();
  edit("Walden.md", (old) => `---\ntags: x\n---\n${old}\nMy own words\n`);
  files.set("Books/2026/Thoreau.md", files.get("Walden.md")!);
  files.delete("Walden.md");
  device.put("Walden", 3);
  await keeper.run();
  expect(paths()).toEqual(["Books/2026/Thoreau.md", "Emma.md"]);
  expect(text("Books/2026/Thoreau.md")).toMatch(/^---\ntags: x\n---\n[^]*passage 3[^]*\nMy own words\n$/);
});

test("a file whose notes the reader edited is left alone and named, until they want a new one", async () => {
  await filled();
  edit("Walden.md", (old) => old.replace("> passage 1", "> passage 1\n\nI doubt it."));
  const theirs = text("Walden.md");
  // Nothing new to write: nothing to tell.
  await keeper.run();
  expect(keeper.state().edited).toEqual([]);
  device.put("Walden", 2);
  await keeper.run();
  expect(text("Walden.md")).toBe(theirs);
  expect(keeper.state().edited).toEqual(["Walden.md"]);

  await keeper.writeAnew();
  expect(text("Walden.md")).toBe(theirs);
  expect(text("Walden 2.md")).toContain("> passage 2");
  expect(keeper.state().edited).toEqual([]);
  device.put("Walden", 3);
  await keeper.run();
  expect(text("Walden 2.md")).toContain("> passage 3");
  expect(text("Walden.md")).toBe(theirs);
});

test("taking the edit out again lets the updates go on; so does taking the comments out stop them", async () => {
  await filled();
  const original = text("Walden.md");
  edit("Walden.md", (old) => old.replace("passage 1", "x"));
  device.put("Walden", 2);
  await keeper.run();
  save(files, "Walden.md", original);
  device.put("Walden", 3);
  await keeper.run();
  expect(text("Walden.md")).toContain("> passage 3");
  expect(keeper.state().edited).toEqual([]);

  save(files, "Emma.md", "all mine now");
  device.put("Emma", 5);
  await keeper.run();
  expect(text("Emma.md")).toBe("all mine now");
  expect(keeper.state().edited).toEqual(["Emma.md"]);
});

test("a deleted file stays deleted until the book has something new", async () => {
  await filled();
  files.delete("Walden.md");
  device.notices.notes.push("Walden");
  await keeper.run();
  expect(paths()).toEqual(["Emma.md"]);
  device.put("Walden", 2);
  await keeper.run();
  expect(paths()).toEqual(["Emma.md", "Walden.md"]);
});

test("files that are not ours are never touched: a name that is taken gets a number", async () => {
  save(files, "walden.md", "my essay");
  save(files, "Emma.md", "my essay");
  device.put("Walden", 1);
  device.put("Emma", 1);
  // Two books of one name each keep their own.
  device.put("other", 1, { title: "Emma", filename: "Emma.md" });
  await keeper.choose();
  await keeper.run();
  expect(paths()).toEqual(["Emma 2.md", "Emma 3.md", "Emma.md", "Walden 2.md", "walden.md"]);
  expect([text("walden.md"), text("Emma.md")]).toEqual(["my essay", "my essay"]);
  expect(["Emma 2.md", "Emma 3.md"].map((path) => readRegion(text(path))!.meta.book).sort()).toEqual(["Emma", "other"]);
});

test("a book without its last mark keeps its file; one that left the library too, untouched", async () => {
  await filled();
  device.put("Walden", 0);
  device.books.delete("Emma");
  device.notices.notes.push("Emma");
  await keeper.run();
  expect(text("Walden.md")).not.toContain("passage");
  expect(text("Emma.md")).toContain("passage 2");
  expect(keeper.state().books).toBe(1);
});

test("a file written by someone in the same moment is read again, not overwritten", async () => {
  await filled();
  let times = 0;
  device.before = (path) => {
    if (times++ === 0) edit(path, (old) => `${old}\nadded meanwhile\n`);
  };
  device.put("Walden", 2);
  await keeper.run();
  expect(text("Walden.md")).toMatch(/passage 2[^]*added meanwhile/);

  // One that never rests waits for the next run, and is no error to show.
  device.before = (path) => edit(path, (old) => `${old}.`);
  device.put("Walden", 3);
  await keeper.run();
  expect(keeper.state().problem).toBeNull();
  device.before = null;
  await keeper.run();
  expect(text("Walden.md")).toContain("passage 3");
});

test("another folder is filled; the same one elsewhere is recognised", async () => {
  await filled();
  const moved = new Map(files);
  files.clear();
  await keeper.choose();
  await keeper.run();
  expect(paths()).toEqual(["Emma.md", "Walden.md"]);
  files.clear();
  for (const [path, file] of moved) files.set(path, file);
  device.writes = [];
  await keeper.choose();
  await keeper.run();
  expect(device.writes).toEqual([]);
  expect(paths()).toEqual(["Emma.md", "Walden.md"]);
});

test("a folder handed over after the first was taken back starts from what is in it", async () => {
  await filled();
  device.folder = null;
  await keeper.run();
  expect(keeper.state()).toMatchObject({ folder: null, books: 0 });
  files.clear();
  device.next = "folder-2";
  device.put("Untouched", 0);
  await keeper.choose();
  await keeper.run();
  expect(paths()).toEqual(["Emma.md", "Walden.md"]);
});

test("a disk that is away costs nothing: the changes wait, the file is written when it is back", async () => {
  await filled();
  device.folder!.state = "missing";
  device.put("Walden", 2);
  await keeper.run();
  expect(keeper.state()).toMatchObject({ folder: { state: "missing" }, problem: null, books: 2 });
  device.folder!.state = "available";
  await keeper.run();
  expect(text("Walden.md")).toContain("passage 2");
});

test("a full disk stops the run and says so; what was left is written later", async () => {
  await filled();
  device.put("Walden", 2);
  device.put("Emma", 3);
  device.failing = () => "fs/no-space";
  await keeper.run();
  expect(keeper.state().problem).toBe("fs/no-space");
  expect(device.warned).toEqual(["book-failed fs/no-space"]);
  device.failing = null;
  keeper = new NotesKeeper(device);
  await keeper.run();
  expect(keeper.state().problem).toBeNull();
  expect(text("Walden.md") + text("Emma.md")).toMatch(/passage 2[^]*passage 3/);
});

test("one book that cannot be read does not hold up the others", async () => {
  device.put("Broken", 1);
  device.put("Walden", 1);
  await keeper.choose();
  const read = device.document;
  device.document = async (bookId) => {
    if (bookId === "Broken") throw coded("db/locked");
    return read(bookId);
  };
  await keeper.run();
  expect(paths()).toEqual(["Walden.md"]);
  expect(keeper.state().problem).toBe("db/locked");
  device.document = read;
  await keeper.run();
  expect(paths()).toEqual(["Broken.md", "Walden.md"]);
  expect(keeper.state().problem).toBeNull();
});

test("a new title reaches the notes; turning pages reads nothing", async () => {
  await filled();
  device.reads = [];
  device.notices.books.push("Walden", "Emma", "Untouched");
  await keeper.run();
  expect(device.reads).toEqual([]);
  device.put("Walden", 1, { title: "Walden, or Life in the Woods" });
  device.notices = { notes: [], books: ["Walden"] };
  await keeper.run();
  // Links to the file still work: it keeps its name.
  expect(paths()).toEqual(["Emma.md", "Walden.md"]);
  expect(text("Walden.md")).toContain("# Walden, or Life in the Woods");
});

test("a history that was cut makes it look at every book again", async () => {
  await filled();
  device.put("Walden", 2);
  device.put("Emma", 4);
  device.expired = true;
  await keeper.run();
  expect(text("Walden.md") + text("Emma.md")).toMatch(/passage 2[^]*passage 4/);
});

test("two devices with one synced folder settle on one file and do not write in turns", async () => {
  await filled();
  const phone = new Device(files);
  for (const [bookId, book] of device.books) phone.books.set(bookId, { ...book, text: `${book.text}(auf Deutsch)` });
  const onPhone = new NotesKeeper(phone);
  await onPhone.choose();
  await onPhone.run();
  expect(phone.writes).toEqual([]);
  expect(paths()).toEqual(["Emma.md", "Walden.md"]);

  // The phone has a new note this device has not heard of.
  phone.put("Walden", 2);
  await onPhone.run();
  device.writes = [];
  device.notices.notes.push("Walden");
  await keeper.run();
  expect(device.writes).toEqual([]);
  expect(text("Walden.md")).toContain("passage 2");
  // Once it has, there is nothing left to do.
  device.put("Walden", 2);
  await keeper.run();
  expect(device.writes).toEqual([]);
});

test("a device that has the book puts the notes under its chapters", async () => {
  device.put("Walden", 1, { chapters: false, revision: "same" });
  await keeper.choose();
  await keeper.run();
  device.put("Walden", 1, { chapters: true, revision: "same", text: "# Walden\n\n## Economy\n\n> passage 1\n" });
  await keeper.run();
  expect(text("Walden.md")).toContain("## Economy");
  device.put("Walden", 1, { chapters: false, revision: "same" });
  await keeper.run();
  expect(text("Walden.md")).toContain("## Economy");
});
