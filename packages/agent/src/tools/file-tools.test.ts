import { expect, test } from "bun:test";
import { AppError, type BookImportTaskSnapshot, type ResourceRef } from "@read-aware/core";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildFileTools } from "./file-tools";

const ref = (id: string, name: string, size = 10, source: ResourceRef["source"] = "picked"): ResourceRef => ({
  id,
  name,
  mimeType: "application/octet-stream",
  size,
  state: "ready",
  source,
  expiresAt: 0,
});

/** A host with these files; imports end as `outcomes` says, by file id. */
function fixture(
  files: Record<string, { ref: ResourceRef; bytes?: Uint8Array }>,
  outcomes: Record<string, unknown> = {},
) {
  const { deps, stores } = createInMemoryDeps();
  const calls: string[] = [];
  let picked: unknown;
  deps.resources = (thread) => ({
    pick: async (options) => {
      picked = options;
      return { cancelled: false, resources: Object.values(files).map((file) => file.ref) };
    },
    stat: async (id) => {
      if (!files[id]) throw new AppError("fs/not-found", "Unknown file");
      return files[id].ref;
    },
    read: async (id, offset, length) => {
      const data = files[id]!.bytes!.slice(offset, offset + length);
      const nextOffset = offset + data.byteLength;
      return { data: data.buffer, nextOffset, eof: nextOffset === files[id]!.bytes!.byteLength };
    },
    release: async (id) => void calls.push(`release ${thread} ${id}`),
  });
  const task = (id: string, phase: BookImportTaskSnapshot["phase"]): BookImportTaskSnapshot => ({
    taskId: `task-${id}`,
    sourceName: files[id]?.ref.name ?? id,
    phase,
    revision: 1,
    createdAt: "",
    updatedAt: "",
    cancellable: false,
    cancelRequested: false,
    errorCode: null,
    receipt: null,
  });
  deps.library.listBookFormats = async () =>
    [
      { format: "epub", extensions: ["epub"] },
      { format: "fb2", extensions: ["fb2", "fb2.zip"] },
    ] as never;
  deps.library.startImportResource = async (_thread, id) => {
    calls.push(`import ${id}`);
    return task(id, "queued");
  };
  deps.library.getImportTask = async (_thread, taskId) => {
    const id = taskId.slice(5);
    const result = outcomes[id];
    if (result instanceof Error) throw result;
    return { ...task(id, "completed"), ...(result as object) };
  };
  const tools = (scope: Parameters<typeof buildFileTools>[0]) => buildFileTools(scope, deps);
  return { deps, stores, calls, tools, picked: () => picked };
}
const parsed = (result: { content: unknown[] }) => JSON.parse((result.content[0] as { text: string }).text);
const receipt = (status: "imported" | "duplicate", id: string, title: string) => ({
  receipt: { status, book: { id, title } },
});
const shelf = { kind: "global", threadId: "chat" } as const;

test("import_book opens the dialog for book files, waits for each and lets every file go", async () => {
  const f = fixture(
    { a: { ref: ref("a", "Emma.epub") }, b: { ref: ref("b", "Copy.epub") }, c: { ref: ref("c", "Locked.epub") } },
    {
      a: receipt("imported", "book-a", "Emma"),
      b: receipt("duplicate", "book-b", "Persuasion"),
      c: { phase: "failed", errorCode: "book/drm" },
    },
  );
  const [importBook] = f.tools(shelf);
  expect(parsed(await importBook!.execute("import", {}))).toEqual({
    books: [
      { file: "Emma.epub", status: "imported", bookId: "book-a", title: "Emma" },
      { file: "Copy.epub", status: "duplicate", bookId: "book-b", title: "Persuasion" },
      { file: "Locked.epub", status: "failed", errorCode: "book/drm" },
    ],
  });
  // A file dialog filters by the last extension only.
  expect(f.picked()).toEqual({ multiple: true, extensions: ["epub", "fb2", "zip"] });
  expect(f.stores.interactions).toHaveLength(0);
  expect(f.calls.filter((call) => call.startsWith("release"))).toEqual(
    ["a", "b", "c"].map((id) => `release global:chat ${id}`),
  );
});

test("one file that cannot be read does not take the others with it", async () => {
  const f = fixture(
    { a: { ref: ref("a", "Gone.epub") }, b: { ref: ref("b", "Emma.epub") } },
    { a: new AppError("fs/not-found", "gone"), b: receipt("imported", "book", "Emma") },
  );
  const { books } = parsed(await f.tools(shelf)[0]!.execute("import", {}));
  expect(books).toMatchObject([{ status: "failed", errorCode: "fs/not-found" }, { status: "imported" }]);
});

test("a book from the web is downloaded only once the reader approves that address", async () => {
  const f = fixture({}, { web: receipt("imported", "book", "Emma") });
  const downloads: unknown[] = [];
  f.deps.downloadResource = async (_thread, input) => {
    downloads.push(input);
    return { status: "downloaded", resource: ref("web", "emma.epub", 10, "created") };
  };
  const importBook = f.tools(shelf)[0]!;
  const input = { url: "https://example.com/emma.epub", name: "emma.epub" };
  expect(parsed(await importBook.execute("import", input)).books).toMatchObject([{ bookId: "book" }]);
  expect(f.stores.interactions).toMatchObject([
    { action: "download-resource", subject: "emma.epub\nhttps://example.com/emma.epub" },
  ]);
  f.deps.interactions.request = async () => ({ optionId: "decline" });
  expect(parsed(await importBook.execute("import", input))).toEqual({ cancelled: true });
  expect(downloads).toHaveLength(1);
  await expect(importBook.execute("import", { url: input.url })).rejects.toMatchObject({ code: "ui/invalid-target" });
});

test("a redirect downloads nothing and hands the new address back", async () => {
  const f = fixture({});
  const redirect = { status: "redirect", url: "https://cdn.example.com/emma.epub" };
  f.deps.downloadResource = async () => redirect as never;
  const input = { url: "https://example.com/emma.epub", name: "emma.epub" };
  expect(parsed(await f.tools(shelf)[0]!.execute("import", input))).toEqual(redirect);
  expect(f.calls).toEqual([]);
});

test("a book conversation reads files but imports nothing", () => {
  const f = fixture({});
  expect(f.tools({ kind: "book", bookId: "book" }).map((tool) => tool.name)).toEqual(["read_file"]);
});

test("read_file reads a long text on from where it stopped, never splitting a character", async () => {
  const text = "读书笔记。".repeat(1_500);
  const bytes = new TextEncoder().encode(text);
  const f = fixture({ notes: { ref: ref("notes", "笔记.txt", bytes.byteLength), bytes } });
  const readFile = f.tools(shelf)[1]!;
  let page = parsed(await readFile.execute("read", {}));
  expect(page).toMatchObject({ id: "notes", name: "笔记.txt", eof: false });
  let all = page.text;
  for (let i = 0; !page.eof && i < 10; i++) {
    page = parsed(await readFile.execute("read", { id: page.id, offset: page.nextOffset }));
    all += page.text;
  }
  expect(all).toBe(text);
  expect(page).not.toHaveProperty("nextOffset");
});

test("read_file refuses a book's own file and what is not text", async () => {
  const f = fixture({
    book: { ref: ref("book", "Emma.epub", 4, "book"), bytes: new Uint8Array([1, 2, 3, 4]) },
    image: {
      ref: ref("image", "photo.png", 12),
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]),
    },
    zeros: { ref: ref("zeros", "data.bin", 2), bytes: new Uint8Array([0, 0]) },
  });
  const readFile = f.tools(shelf)[1]!;
  await expect(readFile.execute("read", { id: "book" })).rejects.toMatchObject({ code: "memory/forbidden" });
  for (const id of ["image", "zeros"])
    await expect(readFile.execute("read", { id })).rejects.toMatchObject({ code: "ui/invalid-target" });
});

test("read_file reads a Chinese text in the encoding it was saved in", async () => {
  // 「海是一面镜子。」 as Notepad saved it for years, in GBK.
  const line = [0xba, 0xa3, 0xca, 0xc7, 0xd2, 0xbb, 0xc3, 0xe6, 0xbe, 0xb5, 0xd7, 0xd3, 0xa1, 0xa3];
  const bytes = new Uint8Array(Array.from({ length: 2_000 }, () => line).flat());
  const readFile = fixture({ old: { ref: ref("old", "旧笔记.txt", bytes.byteLength), bytes } }).tools(shelf)[1]!;
  let all = "";
  for (let offset: number | undefined = 0; offset !== undefined && all.length < 20_000; ) {
    const page = parsed(await readFile.execute("read", { id: "old", offset }));
    all += page.text;
    offset = page.nextOffset;
  }
  expect(all).toBe("海是一面镜子。".repeat(2_000));
});
