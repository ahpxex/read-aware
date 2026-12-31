/** The host calls of one activation, as the keeper sees them. */
import type { PluginContext } from "@read-aware/plugin-types";
import type { BookRecord, KeeperPort, Progress } from "./keeper";
import { tr } from "./strings";

const PROGRESS = "progress";
const RECORDS = "files";
const CHANGES = { areas: ["annotations", "conversations", "library"] as const };

export function hostPort(ctx: PluginContext): KeeperPort {
  const folders = ctx.services.folders;
  const annotations = ctx.domains.annotations?.queries;
  const library = ctx.domains.library?.queries.books;
  if (!folders || !annotations?.document || !annotations.documentBooks || !library)
    throw Object.assign(new Error("Folder and notes access missing"), { code: "plugin/permission-denied" });
  const { document, documentBooks } = annotations;
  const { changes, storage, logging } = ctx.services;
  const records = storage.collection(RECORDS);
  const query = { areas: [...CHANGES.areas] };
  return {
    folders: () => folders.list(),
    choose: async (replaces) => (await folders.choose(replaces ? { replaces } : {})).folder,
    entries: (folder, relativePath, cursor) =>
      folders.entries(folder, { limit: 100, ...(relativePath && { relativePath }), ...(cursor && { cursor }) }),
    read: (folder, path) => folders.readText(folder, path),
    write: (folder, path, text, expected) => folders.writeText(folder, path, text, { expected }),
    document: (bookId) => document(bookId),
    documentBooks: () => documentBooks(),
    book: (bookId) => library.get(bookId),
    openChanges: async () => (await changes.open(query)).cursor,
    readChanges: async (from) => {
      const page = await changes.read(query, from, 100);
      const notes: (string | null)[] = [];
      const books: string[] = [];
      for (const { areas, bookId } of page.changes) {
        if (areas.includes("annotations")) notes.push(bookId ?? null);
        // Without a book it is one of the conversations outside every book.
        else if (bookId) (areas.includes("conversations") ? notes : books).push(bookId);
      }
      return { notes, books, cursor: page.cursor, hasMore: page.hasMore };
    },
    loadRecords: async () => {
      const all = new Map<string, BookRecord>();
      for (let cursor: string | undefined; ; ) {
        const page = await records.page<BookRecord>({ limit: 200, ...(cursor && { cursor }) });
        if (page.status === "stale-cursor") {
          all.clear();
          cursor = undefined;
          continue;
        }
        for (const item of page.items) all.set(item.id, item.data);
        if (!page.nextCursor) return all;
        cursor = page.nextCursor;
      }
    },
    saveRecord: (bookId, record) => (record ? records.put(bookId, record) : records.delete(bookId)),
    loadProgress: () => storage.getDurable<Progress>(PROGRESS),
    saveProgress: (progress) => storage.set(PROGRESS, progress),
    hint: () => tr(ctx.locale, "hint"),
    now: () => Date.now(),
    warn: (event, code) => {
      void logging.write({ level: "warn", event, errorCode: code }).catch((error: unknown) => {
        console.warn("Notes in a Folder: writing to the log failed", error);
      });
    },
  };
}
