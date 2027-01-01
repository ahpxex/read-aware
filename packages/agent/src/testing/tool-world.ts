/**
 * One small library every agent tool has something to do in, for the tests that
 * call the tools with arguments nobody would write down (tool-calls.property).
 *
 * The ids are as opaque as the app's own, so a test can tell one that leaked
 * into words meant for the reader. What a later chapter says is marked, so a
 * test can tell a spoiler that got past the reader's position. Ports the plain
 * in-memory host leaves unattached (files, the web, pictures, the clipboard,
 * sync) are attached here, and what they do is recorded in `effects`.
 */
import { AppError, type BookImportTaskSnapshot, type BookStats, type Id, type ResourceRef } from "@read-aware/core";
import type { RuntimeDeps, UserInteractionRequest } from "../ports";
import type { ThreadScope } from "../thread-scope";
import { buildAgentTools } from "../tools/registry";
import { createAgentTurnState, type AgentTurnState } from "../tools/turn-state";
import { createInMemoryDeps, seedMemory, type InMemorySeed, type InMemoryStores } from "./fixtures";

/** An unfinished novel: open in the reader, which has reached the end of its second chapter. */
export const NOVEL = "5d0c1e7a-8f3b-4c52-9a61-0b7e2f94c3d1" as Id;
/** A finished book with marks, tags and a collection. */
export const ESSAYS = "a94f6b20-31d7-4e8c-b5f2-6c1d08e7a935" as Id;
/** A scanned PDF: on the shelf, readable, and without a word of text. */
export const SCAN = "e1b82c4d-70a9-4f16-8d3e-92c5a6f0b748" as Id;
export const BOOKS = [NOVEL, ESSAYS, SCAN] as const;
/** Well-formed, and nobody's. */
export const NOBODY = "00000000-dead-4bad-8bad-000000000000";

export const COLLECTION = "c7e3590f-2b64-4a1d-9f08-d5b16e82c4a7" as Id;
export const HIGHLIGHT = "b2f7d914-6e05-4c3a-8b91-7f4e0d2c6a58" as Id;
export const NOTE = "d86a1c35-94bf-4270-a7e3-1e5b9c08f264" as Id;
export const BOOKMARK = "f40b7e62-1ca8-4d95-b630-a8d27c19e5f3";
export const USER_MEMORY = "16c9f3a8-5d72-4be0-94a7-c03e8b6f1d25";
export const NOVEL_MEMORY = "738e0d4b-a6f1-4c29-8e57-b91d2c60f4a3";
export const THREAD = "2ef85a07-c41d-4936-b7c8-5a90e6d3f172";
/** The conversation the tools run in. */
export const HERE = "91d4c6be-07f3-4a85-8c2e-e6b35f1a9d70";
export const FILE = "4b6d2f09-e8a7-4153-9c70-d1f5a3e84b62";

/** What only the chapters after the reader's position say. */
export const SPOILER = "QUILLFEATHER";

export const INTERNAL_IDS = [
  ...BOOKS,
  COLLECTION,
  HIGHLIGHT,
  NOTE,
  BOOKMARK,
  USER_MEMORY,
  NOVEL_MEMORY,
  THREAD,
  HERE,
  FILE,
] as const;

const at = (day: number) => new Date(Date.UTC(2026, 8, day, 8)).toISOString();

const stats = (bookId: Id, status: BookStats["status"], minutes: number): BookStats => ({
  bookId,
  status,
  progressPercent: status === "finished" ? 100 : 40,
  totalMs: minutes * 60_000,
  firstReadAt: at(1),
  lastReadAt: at(9),
  daily: { "2026-09-01": minutes * 60_000 },
});

function seed(): InMemorySeed {
  return {
    books: [
      {
        id: NOVEL,
        title: "The Salt Harbour",
        author: "Mira Vale",
        format: "epub",
        status: "reading",
        progressPercent: 40,
        narrativity: "narrative",
        spoilerSensitive: true,
        starred: false,
        tags: ["Mystery", "海"],
        addedAt: at(1),
        updatedAt: at(1),
        fileOnDevice: true,
        fileSize: 120_000,
      },
      {
        id: ESSAYS,
        title: "散文集 🌊",
        author: "林溪",
        format: "epub",
        status: "finished",
        progressPercent: 100,
        narrativity: "expository",
        spoilerSensitive: false,
        starred: true,
        rating: 4.5,
        collectionId: COLLECTION,
        tags: ["海"],
        addedAt: at(2),
        updatedAt: at(2),
        fileOnDevice: true,
        fileSize: 98_000,
      },
      {
        id: SCAN,
        title: "Harbour charts",
        format: "pdf",
        status: "unread",
        addedAt: at(3),
        updatedAt: at(3),
        fileOnDevice: true,
        fileSize: 9_000_000,
      },
    ],
    collections: [{ id: COLLECTION, name: "Sea books", createdAt: at(1) }],
    chapters: {
      [NOVEL]: [
        { title: "One", text: "The lighthouse 🌊 was dark.\nNobody in the harbour spoke of it." },
        { title: "Two", text: "She counted the boats.\n她数了数船，一共七条。" },
        { title: "Three", text: `The keeper, ${SPOILER}, had sunk the eighth boat.` },
        { title: "Four", text: `${SPOILER} left the harbour at dawn.` },
      ],
      [ESSAYS]: [
        { title: "海", text: "海是一面镜子。\n镜子里有𠮷野家的灯。" },
        { title: "灯", text: "The lamp is a promise." },
      ],
      [SCAN]: [{ title: undefined, text: "" }],
    },
    bookStats: [stats(NOVEL, "reading", 90), stats(ESSAYS, "finished", 400)],
    bookmarks: [
      {
        id: BOOKMARK,
        bookId: NOVEL,
        name: "The dark lamp",
        kind: "location",
        target: { contentVersion: "v1", fraction: 0.2 },
        createdAt: at(2),
        updatedAt: at(2),
      },
    ],
    annotations: [
      {
        kind: "highlight",
        id: HIGHLIGHT,
        bookId: NOVEL,
        text: "She counted the boats.",
        color: "yellow",
        style: "highlight",
        createdAt: at(3),
        updatedAt: at(3),
      },
      { kind: "note", id: NOTE, bookId: ESSAYS, body: "镜子 again 🌊", createdAt: at(4), updatedAt: at(4) },
    ],
    memories: [
      seedMemory({ id: USER_MEMORY, scope: "user", content: "Prefers short answers.", kind: "preference" }),
      seedMemory({ id: NOVEL_MEMORY, scope: `book:${NOVEL}`, content: "Suspects the harbour master." }),
    ],
    profile: "Reads at night 🌙, mostly novels about the sea.",
    turns: {
      [`global:${THREAD}`]: [
        { id: "turn-1", role: "user", content: "What should I read next?", createdAt: at(5) },
        { id: "turn-2", role: "assistant", content: "Something about the sea.", createdAt: at(5) },
      ],
      [`book:${ESSAYS}`]: [{ id: "turn-3", role: "user", content: "镜子是什么意思？", createdAt: at(6) }],
    },
    insights: { [`book:${ESSAYS}`]: "They talked about mirrors." },
    metadataProviders: [
      {
        providerId: "open-library",
        name: "Open Library",
        fields: ["publisher"],
        automatic: false,
        results: { [NOVEL]: { publisher: "Quay Press" } },
      } as NonNullable<InMemorySeed["metadataProviders"]>[number],
    ],
  };
}

export interface ToolWorld {
  scope: ThreadScope;
  deps: RuntimeDeps;
  stores: InMemoryStores;
  state: AgentTurnState;
  /** What left the app or reached the computer: files, the clipboard, downloads, sync. */
  effects: string[];
  /** The cards the reader was shown, and how they answer them. */
  cards: UserInteractionRequest[];
  /** Everything a tool can change, as one comparable string. */
  snapshot(): string;
}

/** The reader's answer to every card. */
export type Answer = "approve" | "decline" | "dismiss";

export function createToolWorld(
  kind: "global" | "book",
  {
    answer = "approve" as Answer,
    file: bytes = new TextEncoder().encode("海 is the sea 🌊\n"),
  }: { answer?: Answer; file?: Uint8Array } = {},
): ToolWorld {
  const { deps, stores } = createInMemoryDeps(seed());
  const effects: string[] = [];
  const cards: UserInteractionRequest[] = [];
  const scope: ThreadScope = kind === "book" ? { kind, bookId: NOVEL } : { kind, threadId: HERE };

  const state = createAgentTurnState();
  if (kind === "book") {
    state.spoilerProtected = true;
    state.spoilerFence = state.positionFence = { throughChapterIndex: 1, readerChapterIndex: 1 };
    state.bookMemoryBoundary = { kind: "before", chapterIndex: 1 };
  }

  const request = deps.interactions.request;
  deps.interactions.request = async (card, signal) => {
    signal?.throwIfAborted();
    cards.push(structuredClone(card));
    if (answer === "dismiss") return { cancelled: true };
    if (card.kind === "permission")
      return answer === "approve"
        ? { optionId: "approve", text: "Approved" }
        : { optionId: "decline", text: "Declined" };
    return answer === "approve" ? request(card, signal) : { cancelled: true };
  };

  const act = (signal: AbortSignal | undefined, effect: string) => {
    signal?.throwIfAborted();
    effects.push(effect);
  };
  deps.hostIO.writeClipboard = async (text, signal) => act(signal, `clipboard:${JSON.stringify(text)}`);
  deps.hostIO.exportFile = async (file, signal) => {
    act(signal, `export:${JSON.stringify(file)}`);
    return true;
  };
  deps.exportData = async () => {
    act(undefined, "export-data");
    return { cancelled: false, fileName: "ReadAware.zip", size: 2_048, counts: { books: 3 }, missingBookFiles: 0 };
  };
  const unconnected = deps.sync.snapshot;
  deps.sync.snapshot = async () => ({ ...(await unconnected()), connected: true, state: "idle", backend: "relay" });
  deps.sync.requestSync = async () => {
    act(undefined, "sync");
    return { status: "completed", snapshot: await deps.sync.snapshot() };
  };
  const exportBookFiles = deps.library.exportBookFiles;
  deps.library.exportBookFiles = async (ids, signal) => {
    act(signal, `export-books:${ids.join()}`);
    return exportBookFiles(ids, signal);
  };

  const fetched = { provider: "fixture", retrievedAt: at(9) };
  deps.web = {
    configured: () => true,
    search: async ({ query }) => ({
      ...fetched,
      query,
      sources: [{ title: "Example", url: "https://example.com/", snippet: "Example Domain" }],
    }),
    fetch: async ({ url }) => ({
      ...fetched,
      url,
      finalUrl: url,
      title: "Example",
      text: "Example Domain",
      offset: 0,
      nextOffset: null,
    }),
  };

  const file: ResourceRef = {
    id: FILE,
    name: "notes.txt",
    mimeType: "text/plain",
    size: bytes.length,
    state: "ready",
    source: "picked",
    expiresAt: Date.parse("2027-09-10T12:00:00Z"),
  };
  const owned = (id: string) => {
    if (id !== FILE) throw new AppError("fs/not-found", "No such file");
  };
  deps.resources = () => ({
    pick: async (_options, signal) => {
      signal?.throwIfAborted();
      return { cancelled: false, resources: [file] };
    },
    stat: async (id) => {
      owned(id);
      return file;
    },
    read: async (id, offset, limit) => {
      owned(id);
      if (offset > bytes.length) throw new AppError("fs/invalid-path", "Past the end of the file");
      const data = bytes.slice(offset, offset + limit);
      const next = offset + data.length;
      return { data: data.buffer, nextOffset: next, eof: next === bytes.length };
    },
    release: async () => {},
  });
  deps.downloadResource = async (_owner, { url }, signal) => {
    act(signal, `download:${url}`);
    return { status: "downloaded", resource: file };
  };
  const imported: BookImportTaskSnapshot = {
    taskId: "import-task",
    sourceName: file.name,
    phase: "completed",
    revision: 1,
    createdAt: at(9),
    updatedAt: at(9),
    cancellable: false,
    cancelRequested: false,
    errorCode: null,
    receipt: {
      status: "duplicate",
      book: {
        id: ESSAYS,
        title: "散文集 🌊",
        format: "epub",
        starred: true,
        collectionId: null,
        addedAt: at(2),
        updatedAt: at(2),
      },
    },
  };
  deps.library.startImportResource = async (_owner, _id, signal) => {
    act(signal, "import");
    return imported;
  };
  deps.library.getImportTask = async () => imported;

  /** Two links and two pictures in every section of the novel; what the later ones say is a spoiler. */
  const sectionOf = async (
    input: { bookId: string; contentVersion: string; sectionIndex: number; throughChapterIndex?: number },
    signal?: AbortSignal,
  ) => {
    signal?.throwIfAborted();
    const chapters = stores.chapters.get(input.bookId);
    if (!chapters) throw new AppError("library/book-not-found", "Unknown book");
    if (input.contentVersion !== (await deps.bookText.getNavigationToc(input.bookId as Id)).contentVersion)
      throw new AppError("reader/stale-location", "The book changed");
    if (input.sectionIndex >= chapters.length)
      throw new AppError("library/invalid-reference", "The book has no such section");
    if (input.throughChapterIndex !== undefined && input.sectionIndex > input.throughChapterIndex)
      throw new AppError("library/range-forbidden", "Past the reading position");
    return chapters[input.sectionIndex]!.text;
  };
  const two = (offset = 0, limit = 20) =>
    [0, 1].slice(offset, offset + limit).map((index) => ({ index, next: index + 1 < 2 ? index + 1 : null }));
  deps.bookText.listImages = async (input, signal) => {
    const alt = await sectionOf(input, signal);
    const { bookId, contentVersion, sectionIndex } = input;
    const items = two(input.offset, input.limit).map(({ index }) => ({
      image: { bookId, contentVersion, sectionIndex, index },
      alt,
    }));
    return { bookId, contentVersion, sectionIndex, status: "available", items, total: 2, nextOffset: null };
  };
  deps.bookText.readImageInput = async (_owner, { image, ...fence }, signal) => {
    const alt = await sectionOf({ ...image, ...fence }, signal);
    return { status: "missing", image: { image, alt } };
  };
  deps.bookText.listReferences = async (input, signal) => {
    const label = await sectionOf(input, signal);
    const { bookId, contentVersion, sectionIndex } = input;
    const items = two(input.offset, input.limit).map(({ index }) => ({
      reference: { bookId, contentVersion, sectionIndex, index },
      kind: "internal" as const,
      label,
    }));
    return {
      bookId,
      contentVersion,
      sectionIndex,
      status: "available",
      items,
      total: 2,
      nextOffset: null,
    } as unknown as Awaited<ReturnType<RuntimeDeps["bookText"]["listReferences"]>>;
  };
  deps.bookText.readReference = async ({ reference, offset = 0, ...fence }, signal) => {
    const text = await sectionOf({ ...reference, throughChapterIndex: fence.throughChapterIndex }, signal);
    return {
      reference,
      status: "resolved",
      label: "Note",
      text,
      offset,
      totalLength: text.length,
      nextOffset: null,
    };
  };
  deps.bookText.listNavigationTargets = async (input, signal) => {
    signal?.throwIfAborted();
    const chapters = stores.chapters.get(input.bookId);
    if (!chapters) throw new AppError("library/book-not-found", "Unknown book");
    return {
      bookId: input.bookId,
      contentVersion: input.contentVersion,
      kind: input.kind,
      status: "absent",
      items: [],
      total: 0,
      nextOffset: null,
    };
  };

  const merging = { id: NOVEL, title: "The Salt Harbour", author: "Mira Vale", createdAt: at(1) };
  deps.library.previewMerge = async (bookId) =>
    bookId === NOVEL
      ? {
          revision: `bmg1:${"a".repeat(64)}`,
          keep: merging,
          merged: [{ id: ESSAYS, title: "散文集 🌊", author: "林溪", createdAt: at(2) }],
        }
      : null;
  deps.library.mergeDuplicates = async (_input, signal) => {
    act(signal, "merge");
    return { committed: true, keepId: NOVEL, redirects: [{ from: ESSAYS, to: NOVEL }] };
  };
  deps.settings.resetReading = async (_input, signal) => {
    act(signal, "reset-reading");
    return { changed: [], settings: await deps.settings.getSettings({ section: "reading" }) };
  };
  deps.conversationControl.listThreads = async () =>
    [...stores.turns]
      .filter(([key]) => key.startsWith("global:"))
      .map(([key, turns]) => ({
        id: key.slice("global:".length),
        title: turns[0]?.content ?? "",
        updatedAt: turns[turns.length - 1]?.createdAt ?? at(1),
      })) as Awaited<ReturnType<RuntimeDeps["conversationControl"]["listThreads"]>>;
  const { createThread, selectThread } = deps.conversationControl;
  deps.conversationControl.createThread = async (signal) => {
    act(signal, "new-conversation");
    return createThread(signal);
  };
  deps.conversationControl.selectThread = async (id, signal) => {
    if (id !== HERE && !stores.turns.has(`global:${id}`))
      throw new AppError("ui/invalid-target", "Conversation does not exist");
    act(signal, `select:${id}`);
    return selectThread(id, signal);
  };

  return {
    scope,
    deps,
    stores,
    state,
    effects,
    cards,
    snapshot: () =>
      JSON.stringify([
        stores.books,
        stores.annotations,
        stores.bookmarks,
        stores.collections,
        [...stores.turns],
        [...stores.insights],
        [...stores.titles],
        stores.memories,
        stores.profile,
        stores.settings,
        stores.bookSettings,
        stores.readerRequests,
        effects,
      ]),
  };
}

/** One call of a tool, and what came of it: an answer's text, or the error the model is given. */
export async function callTool(
  { scope, deps, state }: ToolWorld,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ text: string; error?: undefined } | { text?: undefined; error: Error }> {
  const tool = buildAgentTools(scope, deps, state).find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`No tool is called ${name} in this conversation`);
  try {
    const { content } = await tool.execute("call", args, signal);
    return { text: content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n") };
  } catch (error) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
}
