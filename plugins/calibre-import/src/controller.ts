/**
 * One import at a time per activation. The run belongs to the activation, not
 * to the view that started it: closing the page leaves it running, and opening
 * the page again shows where it is.
 */
import type { PluginContext } from "@read-aware/plugin-types";
import { importLibrary, type ImportPort, type ImportState } from "./importer";

type Listener = (state: ImportState | null) => void;

export type ImportController = {
  state(): ImportState | null;
  running(): boolean;
  /** Ask for the library folder and import it. Resolves once the picker closes, not when the import ends. */
  start(): Promise<{ cancelled: boolean }>;
  stop(): void;
  subscribe(listener: Listener): () => void;
  dispose(): void;
};

/** The host calls of one activation, as the importer sees them. */
export function hostPort(ctx: PluginContext): ImportPort {
  const library = ctx.domains.library;
  if (!library?.commands)
    throw Object.assign(new Error("Library write access missing"), { code: "plugin/permission-denied" });
  const books = library.queries.books;
  const commands = library.commands.books;
  const resources = ctx.services.resources;
  const storage = ctx.services.storage;
  return {
    listDirectory: (id, query) => resources.listDirectory(id, query),
    openDirectoryFile: (id, path) => resources.openDirectoryFile(id, path),
    read: (id, offset, length) => resources.read(id, offset, length),
    release: (id) => resources.release(id),
    listFormats: () => books.listFormats(),
    getBook: (bookId) => books.get(bookId),
    getMetadata: (bookId) => books.getMetadata(bookId),
    importResource: async (id) => {
      const receipt = await commands.importResource(id);
      return { status: receipt.status, book: receipt.book };
    },
    editTitle: (bookId, title) => commands.editMetadata(bookId, { title }),
    editFields: async (bookId, fields) => {
      await commands.editFields(bookId, { fields });
    },
    addTags: (bookId, tags) => commands.changeTags([bookId], { add: tags }),
    rate: (bookId, rating) => commands.rate(bookId, rating),
    chooseCover: (bookId, resourceId) => commands.chooseCover(bookId, resourceId),
    recall: (key) => storage.getDurable<string>(key),
    remember: (key, bookId) => storage.set(key, bookId),
    now: () => Date.now(),
  };
}

export function createController(ctx: PluginContext, port: () => ImportPort = () => hostPort(ctx)): ImportController {
  let state: ImportState | null = null;
  let abort: AbortController | null = null;
  let directoryId: string | null = null;
  const listeners = new Set<Listener>();
  const emit = (next: ImportState | null) => {
    state = next;
    for (const listener of listeners) listener(state);
  };
  const resources = ctx.services.resources;
  const releaseDirectory = async () => {
    const id = directoryId;
    directoryId = null;
    if (!id) return;
    try {
      await resources.releaseDirectory(id);
    } catch (error) {
      // An expired grant is already gone; nothing else holds the folder open.
      console.warn("Calibre import: releasing the library folder failed", error);
    }
  };

  return {
    state: () => state,
    running: () => abort !== null,
    async start() {
      if (abort) return { cancelled: false };
      const picked = await resources.pickDirectory();
      if (picked.cancelled || !picked.directory) return { cancelled: true };
      const directory = picked.directory;
      directoryId = directory.id;
      const controller = new AbortController();
      abort = controller;
      const run = async () => {
        try {
          await importLibrary(port(), { directory, signal: controller.signal, onState: emit });
        } catch (error) {
          console.error("Calibre import failed", error);
          emit({ phase: "failed", code: "internal" });
        } finally {
          if (abort === controller) abort = null;
          await releaseDirectory();
          // Listeners re-render with the run over (the stop button goes away).
          emit(state);
        }
      };
      // The run reports its own outcome through the state; it never rejects.
      void run();
      return { cancelled: false };
    },
    stop() {
      abort?.abort();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      abort?.abort();
      listeners.clear();
    },
  };
}
