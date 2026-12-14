/**
 * 全套 RuntimeDeps 的内存假实现 —— 测试与 demo 用。
 * 行为刻意与目标语义对齐：记忆初始低置信、强化 +证据+置信、
 * 检索按 pinned/importance/recency 排序。
 */
import { prepareMemoryAnnotationSource } from "./annotation-source";
import { annotationPageFixture } from "./annotation-pages";
import { createWorkspaceFixture } from "./workspace-fixture";
import { createAnnotationMutationFixture } from "./annotation-mutations";
import { createMemoryManagementFixture } from "./memory-management";
import { createBookClassificationFixture } from "./book-classification";
import { createBookMemoryFixture } from "./book-memory";
import { BookGraphTaskOwner } from "../memory/book-graph-tasks";
import { createMemoryMaintenanceFixture } from "./memory-maintenance";
import {
  AppError,
  canonicalMemoryContent,
  checkedMetadataFields,
  checkedRating,
  checkedTagName,
  pageSettingOptions,
  tagKey,
  type MetadataSource,
} from "@read-aware/core";
import { createProfileFixture } from "./user-profile";
import { createEntityRegistryFixture } from "./entity-registry";
import { createIdentityConsolidationFixture } from "./identity-consolidation";
import { createContextBundleFixture } from "./context-bundles";
import type { Bookmark, BookStats, CollectionSummary, Id, Reminder, StatsOverview } from "@read-aware/core";
import type {
  AnnotationItem,
  BookOverview,
  BookTextHit,
  MetadataProviderSummary,
  ChapterDigest,
  ChapterRef,
  MemoryRecord,
  NewMemoryInput,
  RuntimeDeps,
  TurnRecord,
  UntitledThread,
  UserInteractionRequest,
} from "../ports";
import type {
  AgentSettingChange,
  AgentSettingDescriptor,
  AgentSettingValue,
  AgentSettingsQuery,
  AgentSettingsSnapshot,
} from "../settings";
import { matchesMemoryQuery } from "../memory/query-match";
import { pageMemoryRows } from "../memory/query-page";
import { searchChapters, searchTurnRecords } from "../text/search";
import { createMemoryBookNavigation } from "./book-navigation";
import { createMemoryTextPreparation } from "./book-text-preparation";
import { plainTextLayout } from "./plain-text-layout";

/** 判别联合的可检索文本（fixtures 的 query 过滤用）。 */
function annotationText(a: AnnotationItem): string {
  return a.kind === "note" ? `${a.quotedText ?? ""} ${a.body}` : a.text;
}

export interface ChapterSeed {
  title?: string;
  text: string;
  /** 章节覆盖的 hrefs（阅读位置反查用,同 ChapterRef.hrefs） */
  hrefs?: string[];
  /**
   * 章内阅读坐标。真书快照带着应用抽取出的那份；只有几行文字的合成种子没有，
   * 由换行推出（见 plain-text-layout）。
   */
  layout?: import("@read-aware/core").ChapterLayout;
}

export interface AskRecord {
  bookId: Id;
  question: string;
  anchor?: string;
  chapter?: string;
}

export interface InMemoryStores {
  books: BookOverview[];
  annotations: AnnotationItem[];
  bookmarks: Bookmark[];
  reminders: Reminder[];
  collections: CollectionSummary[];
  bookStats: BookStats[];
  turns: Map<string, TurnRecord[]>;
  insights: Map<string, string>;
  /** Global threads' titles, by thread key (the product keeps them in its projection). */
  titles: Map<string, string>;
  asks: AskRecord[];
  memories: MemoryRecord[];
  savedMemoryInputs: NewMemoryInput[];
  profile: { summary: string | undefined };
  /** bookId → 章节文本（正文抽取的模拟） */
  chapters: Map<string, ChapterSeed[]>;
  /** bookId → 章节读毕纪要（book_memory 投影的模拟） */
  chapterDigests: Map<string, ChapterDigest[]>;
  interactions: UserInteractionRequest[];
  readerRequests: ReaderRequest[];
  settings: AgentSettingsSnapshot;
  bookSettings: Record<string, Record<string, AgentSettingValue>>;
}

export interface InMemorySeed {
  books?: BookOverview[];
  annotations?: AnnotationItem[];
  bookmarks?: Bookmark[];
  reminders?: Reminder[];
  profile?: string;
  memories?: MemoryRecord[];
  /** threadKey → 既有转录（存量用户/旧 agent 场景：记忆管线上线前的历史对话）。 */
  turns?: Record<string, TurnRecord[]>;
  /** threadKey → 既有滚动摘要（缺失 + 有 turns = 待领养的旧线程）。 */
  insights?: Record<string, string>;
  chapters?: Record<string, ChapterSeed[]>;
  chapterDigests?: Record<string, ChapterDigest[]>;
  collections?: CollectionSummary[];
  bookStats?: BookStats[];
  statsOverview?: StatsOverview;
  /** bookId → the file's descriptive fields (the `file` source). */
  bookMetadata?: Record<string, Record<string, unknown>>;
  /** Active plugin metadata providers and what each finds, by book. */
  metadataProviders?: Array<MetadataProviderSummary & { results: Record<string, Record<string, unknown>> }>;
  settings?: AgentSettingsSnapshot;
  /**
   * The reader's answer to a spoiler-access card. Declined unless a scenario
   * says the reader asked for later content: the model cannot approve its own request.
   */
  spoilerAccess?: "approve" | "decline";
  /** The reader's answer to the card that turns a book's spoiler protection off; approved like other permissions. */
  spoilerProtectionOff?: "approve" | "decline";
}

function defaultSettings(): AgentSettingsSnapshot {
  return {
    revision: 0,
    target: { kind: "global" },
    overrides: [],
    settings: [
      {
        path: "general.startView",
        section: "general",
        label: "Start view",
        kind: "enum",
        value: "shelf",
        writable: true,
        options: [
          { value: "shelf", label: "Shelf" },
          { value: "resume", label: "Resume reading" },
        ],
        supportedTargets: ["global"],
      },
      {
        path: "appearance.theme",
        section: "appearance",
        label: "App theme",
        kind: "enum",
        value: "system",
        writable: true,
        options: [
          { value: "system", label: "System", source: "builtin" },
          {
            value: "light",
            label: "Light",
            source: "builtin",
            polarity: "light",
          },
          { value: "dark", label: "Dark", source: "builtin", polarity: "dark" },
        ],
        supportedTargets: ["global"],
      },
      {
        path: "reading.theme",
        section: "reading",
        label: "Page theme",
        kind: "enum",
        value: "warm",
        writable: true,
        options: [
          { value: "auto", label: "Automatic", source: "builtin" },
          {
            value: "light",
            label: "Light",
            source: "builtin",
            polarity: "light",
          },
          {
            value: "warm",
            label: "Warm",
            source: "builtin",
            polarity: "light",
          },
          { value: "dark", label: "Dark", source: "builtin", polarity: "dark" },
        ],
        supportedTargets: ["global", "all-books", "book"],
      },
      {
        path: "reading.fontFamily",
        section: "reading",
        label: "Font family",
        kind: "string",
        value: "curated:inter",
        writable: true,
        supportedTargets: ["global", "all-books", "book"],
      },
      {
        path: "reading.fontSize",
        section: "reading",
        label: "Font size",
        kind: "enum",
        value: "medium",
        writable: true,
        options: ["small", "medium", "large"].map((value) => ({
          value,
          label: value,
        })),
        supportedTargets: ["global", "all-books", "book"],
      },
      {
        path: "reading.readingMode",
        section: "reading",
        label: "Reading mode",
        kind: "enum",
        value: "paginated-double",
        writable: true,
        options: ["scroll", "paginated-single", "paginated-double"].map((value) => ({ value, label: value })),
        supportedTargets: ["global", "all-books", "book"],
      },
      {
        path: "ai.preferences.followStreaming",
        section: "ai",
        label: "Follow streaming",
        kind: "boolean",
        value: false,
        writable: true,
        supportedTargets: ["global"],
      },
      {
        path: "ai.connection.configured",
        section: "ai",
        label: "Connection configured",
        kind: "boolean",
        value: false,
        writable: false,
      },
      {
        path: "ai.connection.credentialConfigured",
        section: "ai",
        label: "Credential configured",
        kind: "boolean",
        value: false,
        writable: false,
      },
    ],
  };
}

function validateFixtureSetting(setting: AgentSettingDescriptor, value: AgentSettingValue): void {
  if (value === null && !setting.nullable) {
    throw new Error(`${setting.path} cannot be null`);
  }
  if (value === null) return;
  if (setting.kind === "boolean" && typeof value !== "boolean") {
    throw new Error(`${setting.path} must be a boolean`);
  }
  if (setting.kind === "string" && typeof value !== "string") {
    throw new Error(`${setting.path} must be a string`);
  }
  if (setting.kind === "integer" && !Number.isInteger(value)) {
    throw new Error(`${setting.path} must be an integer`);
  }
  if (setting.kind === "enum" && !setting.options?.some((option) => Object.is(option.value, value))) {
    throw new Error(`${setting.path} has an unsupported value`);
  }
}

function applySettingChanges(
  current: AgentSettingsSnapshot,
  changes: AgentSettingChange[],
  bookSettings: InMemoryStores["bookSettings"],
): { bookSettings: InMemoryStores["bookSettings"]; settings: AgentSettingsSnapshot; changed: AgentSettingChange[] } {
  const next = structuredClone(current);
  const nextBooks = structuredClone(bookSettings);
  const byPath = new Map(next.settings.map((setting) => [setting.path, setting]));
  const changed: AgentSettingChange[] = [];
  const seen = new Set<string>();

  for (const change of changes) {
    const setting = byPath.get(change.path);
    if (!setting?.writable || !setting.supportedTargets) {
      throw new Error(`unknown or read-only setting: ${change.path}`);
    }
    if (!change.target && setting.supportedTargets.length > 1) {
      throw new Error(`${change.path} requires an explicit target: ${setting.supportedTargets.join(", ")}`);
    }
    const target = change.target ?? { kind: "global" as const };
    if (!setting.supportedTargets.includes(target.kind)) {
      throw new Error(`${change.path} does not support target ${target.kind}`);
    }
    const key = `${change.path}@${target.kind === "book" ? target.bookId : target.kind}`;
    if (seen.has(key)) throw new Error(`duplicate settings change: ${key}`);
    seen.add(key);
    validateFixtureSetting(setting, change.value);
    const currentValue = target.kind === "book" ? nextBooks[target.bookId]?.[change.path] : setting.value;
    const changesOverrides =
      target.kind === "all-books" &&
      Object.values(nextBooks).some((values) => !Object.is(values[change.path] ?? setting.value, change.value));
    if (!Object.is(currentValue, change.value) || changesOverrides) {
      if (target.kind === "book") (nextBooks[target.bookId] ??= {})[change.path] = change.value;
      else {
        setting.value = change.value;
        if (target.kind === "all-books") {
          for (const values of Object.values(nextBooks)) values[change.path] = change.value;
        }
      }
      changed.push({ ...change, target });
    }
  }
  next.revision += changed.length ? 1 : 0;
  next.overrides = Object.entries(nextBooks).map(([bookId, values]) => ({
    target: { kind: "book", bookId },
    paths: Object.keys(values),
  }));
  return { settings: next, bookSettings: nextBooks, changed };
}

function querySettings(
  settings: AgentSettingsSnapshot,
  query: AgentSettingsQuery = {},
  books: InMemoryStores["bookSettings"] = {},
): AgentSettingsSnapshot {
  const target = query.target ?? { kind: "global" as const };
  return {
    revision: settings.revision,
    target,
    overrides: query.section && query.section !== "reading" ? [] : settings.overrides,
    settings: settings.settings
      .filter(
        (setting) =>
          (!query.section || setting.section === query.section) &&
          (target.kind === "global" || setting.supportedTargets?.includes("book")),
      )
      .map((setting) => ({
        ...setting,
        value:
          target.kind === "book" && Object.prototype.hasOwnProperty.call(books[target.bookId] ?? {}, setting.path)
            ? books[target.bookId]![setting.path]!
            : setting.value,
      })),
  };
}

export function seedMemory(
  partial: Partial<MemoryRecord> & Pick<MemoryRecord, "id" | "scope" | "content">,
): MemoryRecord {
  return {
    kind: "fact",
    importance: 0.5,
    evidenceCount: 1,
    createdAt: "2026-06-01T00:00:00Z",
    updatedAt: "2026-06-01T00:00:00Z",
    ...partial,
  };
}

function setFieldValue(
  metadata: Map<string, Map<string, Map<string, unknown>>>,
  bookId: string,
  field: string,
  source: string,
  value: unknown,
) {
  const fields = metadata.get(bookId) ?? new Map<string, Map<string, unknown>>();
  metadata.set(bookId, fields);
  const sources = fields.get(field) ?? new Map<string, unknown>();
  fields.set(field, sources);
  sources.set(source, value);
}

const sourceRank = (source: string) => (source === "user" ? 0 : source === "file" ? 1 : 2);

export function createInMemoryDeps(seed: InMemorySeed = {}): {
  deps: RuntimeDeps;
  stores: InMemoryStores;
} {
  // 深拷贝：种子对象会被端口实现就地修改（starred、note.body、reinforce…），
  // 浅拷贝会让同一 seed 的多次 createInMemoryDeps（eval repetitions）互相污染
  const books = structuredClone(seed.books ?? []);
  // Descriptive metadata by book, field and source, resolved user → file → providers.
  const metadata = new Map<string, Map<string, Map<string, unknown>>>();
  for (const [bookId, fields] of Object.entries(seed.bookMetadata ?? {}))
    for (const [field, value] of Object.entries(fields)) setFieldValue(metadata, bookId, field, "file", value);
  const providers = structuredClone(seed.metadataProviders ?? []);
  const annotations = structuredClone(seed.annotations ?? []);
  const annotationMutations = createAnnotationMutationFixture(annotations);
  const collections = structuredClone(seed.collections ?? []);
  const bookStats = structuredClone(seed.bookStats ?? []);
  const stores: InMemoryStores = {
    books,
    annotations,
    bookmarks: structuredClone(seed.bookmarks ?? []),
    reminders: structuredClone(seed.reminders ?? []),
    collections,
    bookStats,
    turns: new Map(Object.entries(structuredClone(seed.turns ?? {})).map(([key, list]) => [key, [...list]])),
    insights: new Map(Object.entries(structuredClone(seed.insights ?? {}))),
    titles: new Map(),
    asks: [],
    memories: structuredClone(seed.memories ?? []),
    savedMemoryInputs: [],
    profile: { summary: seed.profile },
    chapters: new Map(Object.entries(structuredClone(seed.chapters ?? {}))),
    chapterDigests: new Map(Object.entries(structuredClone(seed.chapterDigests ?? {}))),
    interactions: [],
    readerRequests: [],
    settings: structuredClone(seed.settings ?? defaultSettings()),
    bookSettings: {},
  };
  let memoryCounter = 0;
  let annotationCounter = annotations.length;
  let collectionCounter = collections.length;
  const isActive = (memory: MemoryRecord) => (memory.status ?? "active") === "active";

  const memoryManagement = createMemoryManagementFixture(stores.memories);
  const bookClassification = createBookClassificationFixture(books);
  const entityRegistry = createEntityRegistryFixture();
  const identityConsolidation = createIdentityConsolidationFixture(() => deps, entityRegistry);
  const contextBundles = createContextBundleFixture(() => deps);
  const bookNavigation = createMemoryBookNavigation(stores.chapters);
  const deps: RuntimeDeps = {
    contextBundles,
    readingAiActions: {
      enabled: () => ["explainSelection", "defineTerm", "translate", "summarizeChapter"],
      run: async (action, bookId, signal) => {
        signal?.throwIfAborted();
        return bookId
          ? { status: "context", context: { action, bookId, prompt: "Use the captured reading context." } }
          : { status: "started", action, bookId: "book-1" };
      },
    },
    downloadResource: async () => {
      throw new AppError("ui/unavailable", "Attach a download fixture");
    },
    resources: () => ({
      pickDirectory: async () => ({ cancelled: true, directory: null }),
      listDirectory: async () => ({ entries: [], nextCursor: null, omittedCount: 0 }),
      openDirectoryFile: async () => {
        throw new AppError("ui/unavailable", "No selected directory");
      },
      releaseDirectory: async () => {},
      conditions: async () => [{ kind: "provider", state: "unknown", reason: "fixture-resource-entry" }],
      openAssociated: async () => ({ opened: false }),
      pick: async () => ({ cancelled: true, resources: [] }),
      openBook: async () => null,
      openCover: async () => null,
      copyImage: async () => {
        throw new AppError("ui/unavailable", "Attach an image clipboard fixture");
      },
      create: async () => {
        throw new AppError("ui/unavailable", "Attach a resource fixture");
      },
      stat: async (id) => ({
        id,
        name: "fixture.txt",
        mimeType: "text/plain",
        size: 4,
        state: "ready",
        source: "picked",
        expiresAt: Date.now() + 60000,
      }),
      read: async () => ({ data: new Uint8Array([116, 101, 115, 116]).buffer, nextOffset: 4, eof: true }),
      append: async () => {
        throw new AppError("ui/unavailable", "Attach a resource fixture");
      },
      commit: async () => {
        throw new AppError("ui/unavailable", "Attach a resource fixture");
      },
      save: async () => ({ saved: false }),
      release: async () => {},
    }),
    schedules: {
      list: async () => ({ schedules: [], total: 0, nextOffset: null }),
      control: async () => {
        throw new AppError("ui/unavailable", "Bind a schedule fixture");
      },
    },
    maintenance: {
      requestConnectionTest: async () => ({ action: "test", status: "cancelled" }),
      requestBackup: async (action) => ({ action, status: "cancelled" }),
      snapshot: async () => ({
        supported: false,
        phase: "idle",
        channel: "stable",
        checkedChannel: null,
        currentVersion: "0.5.4",
        availableVersion: null,
        progress: null,
        errorStage: null,
      }),
      checkForUpdates: async () => {
        throw new AppError("ui/unavailable", "Attach an updater fixture");
      },
      openSettings: async (surface) => ({ status: "opened", surface }),
    },
    diagnostics: {
      requestProjectionRepair: async () => {
        throw new AppError("ui/unavailable", "Attach a projection repair fixture");
      },
      requestReport: async () => {
        throw new AppError("ui/unavailable", "Attach a diagnostic report fixture");
      },
      verifyProjections: async () => {
        throw new AppError("ui/unavailable", "Attach a diagnostics fixture");
      },
    },
    sync: {
      snapshot: async () => ({
        revision: 0,
        supported: true,
        connectionBusy: false,
        state: "disabled",
        connected: false,
        backend: null,
        lastSyncAt: null,
        lastErrorCode: null,
        progress: null,
        cycleStartBacklog: null,
        lastCycle: null,
        backfillRemaining: 0,
      }),
      backlog: async () => ({ events: 0, blobs: 0 }),
      account: async () => null,
      requestSync: async () => {
        throw new AppError("ui/unavailable", "Connect a sync fixture");
      },
      openSettings: async () => ({ status: "opened", surface: "dataSync" }),
      connectionOptions: async () => [],
      requestFlow: async () => {
        throw new AppError("ui/unavailable", "Attach a sync account flow fixture");
      },
    },
    conversationControl: {
      turnRequests: async () => [],
      requestTurn: async (request) => ({
        id: "request-fixture",
        target: request.target,
        action: request.action,
        status: "pending",
        createdAt: 0,
      }),
      cancelTurnRequest: async () => {
        throw new AppError("ui/invalid-target", "Attach a conversation request fixture");
      },
      snapshot: async () => ({ revision: 0, selectedGlobalThreadId: "__global__", sessions: [] }),
      listThreads: async () => [],
      createThread: async () => ({
        status: "completed",
        target: { kind: "global", id: `thread-${crypto.randomUUID()}` },
        draft: true,
      }),
      selectThread: async (id) => ({ status: "completed", target: { kind: "global", id } }),
      stop: async (target) => ({ status: "completed", target }),
      clear: async (target) => {
        stores.turns.delete(`${target.kind}:${target.id}`);
        return { status: "completed", target };
      },
    },
    hostIO: {
      listPluginContributions: async () => ({ contributions: [], total: 0, offset: 0, nextOffset: null }),
      listPlugins: async () => ({ plugins: [], total: 0, offset: 0, nextOffset: null }),
      writeClipboard: async () => {
        throw new AppError("ui/unavailable", "Attach a clipboard fixture");
      },
      exportFile: async () => false,
      openExternal: async () => {
        throw new AppError("ui/unavailable", "Attach an external browser fixture");
      },
    },
    bookGraphTasks: new BookGraphTaskOwner(
      async () => {
        throw new AppError("ai/not-configured", "Attach a graph executor for task tests");
      },
      () => {},
    ),
    bookClassification,
    memoryManagement,
    workspace: createWorkspaceFixture(),
    hostCommands: {
      list: async () => ({ version: 1, workspaceRevision: null, commands: [] }),
      execute: async () => {
        throw new Error("Host commands require an attached workspace fixture");
      },
    },
    environment: {
      snapshot: async () => ({
        revision: 1,
        runtime: "desktop",
        platform: "macos",
        locale: "en",
        timeZone: "UTC",
        utcOffsetMinutes: 0,
        networkHint: "unknown",
      }),
    },
    window: {
      snapshot: async () => ({ supported: false, revision: 1 }),
      control: async () => {
        throw new Error("Window controls require a native test adapter");
      },
    },
    library: {
      listDuplicates: async () => ({ groups: [], total: 0, nextOffset: null }),
      previewMerge: async () => null,
      resolveBookId: async () => null,
      mergeDuplicates: async () => {
        throw new AppError("ui/unavailable", "Attach a merge fixture");
      },
      getEnrichment: async () => {
        throw new AppError("ui/unavailable", "Attach an enrichment fixture");
      },
      getContentState: async (bookId) => {
        if (!books.some((book) => book.id === bookId)) throw new AppError("library/book-not-found", "Book not found");
        return { bookId, source: "file", availability: "local", sourceRevision: "fixture", contentVersion: "fixture" };
      },
      // The fixture has no sync backend, so nobody can say whether a missing file still exists.
      checkBookFiles: async (bookIds) => {
        const unknown = (bookIds ?? []).filter((id) => !books.some((book) => book.id === id));
        if (unknown.length) throw new AppError("library/book-not-found", `Unknown book IDs: ${unknown.join(", ")}`);
        const targets = bookIds
          ? books.filter((book) => bookIds.includes(book.id))
          : books.filter((book) => book.format !== "virtual" && book.fileOnDevice === false);
        return {
          checks: targets.map((book) => ({
            bookId: book.id,
            title: book.title,
            file:
              book.format === "virtual"
                ? { state: "virtual" as const }
                : book.fileOnDevice === false
                  ? { state: "unknown" as const, reason: "no-sync" as const }
                  : { state: "on-device" as const },
          })),
          remaining: 0,
        };
      },
      // A user who saves where the dialog suggests: books here are exported,
      // the rest are not on this device. One book goes through a save dialog,
      // where the user may rename it, so it carries no file name.
      exportBookFiles: async (bookIds) => {
        const unknown = bookIds.filter((id) => !books.some((book) => book.id === id));
        if (unknown.length) throw new AppError("library/book-not-found", `Unknown book IDs: ${unknown.join(", ")}`);
        const results = [...new Set(bookIds)].map((bookId) => {
          const book = books.find((entry) => entry.id === bookId)!;
          if (book.format === "virtual" || book.fileOnDevice === false)
            return { status: "unavailable" as const, bookId };
          return bookIds.length === 1
            ? { status: "exported" as const, bookId }
            : { status: "exported" as const, bookId, fileName: `${book.title}.${book.format}` };
        });
        return { cancelled: false, results };
      },
      retryEnrichment: async () => {
        throw new AppError("ui/unavailable", "Attach an enrichment fixture");
      },
      startImportResource: async () => {
        throw new AppError("ui/unavailable", "Attach an import resource fixture");
      },
      getImportTask: async () => {
        throw new AppError("ui/invalid-target", "Attach an import task fixture");
      },
      listImportTasks: async () => [],
      cancelImportTask: async () => {
        throw new AppError("ui/invalid-target", "Attach an import task fixture");
      },
      listBookFormats: async () => [],
      inspectResource: async () => {
        throw new AppError("ui/unavailable", "Attach an inspection fixture");
      },
      getReadingTime: async (query = {}) => ({
        bookId: query.bookId ?? null,
        localDay: query.localDay ?? null,
        observedAtEpochMs: 0,
        settledMs: 0,
        pendingMs: 0,
        totalMs: 0,
        pendingBucketCount: 0,
        pending: [],
        nextCursor: null,
      }),
      getReadingInsights: async (query = {}) => ({
        bookId: query.bookId ?? null,
        source: "settled",
        asOfDay: query.asOfDay ?? "2026-09-09",
        period: query.period ?? "week",
        totalMs: 0,
        daysRead: 0,
        booksRead: 0,
        avgPerDayMs: 0,
        deltaRatio: null,
        bars: [],
        weekdayMs: Array(7).fill(0),
        allTimeHourlyMs: Array(24).fill(0),
        achievements: {
          totalMs: 0,
          currentStreak: 0,
          longestStreak: 0,
          bestDayMs: 0,
          bestDayKey: null,
          daysRead: 0,
          booksRead: 0,
          mostReadBookId: null,
          mostReadBookMs: 0,
          nextMilestoneMs: 3_600_000,
        },
      }),
      listBooks: async () => books,
      listBookRemovalCleanup: async () => ({ items: [], nextCursor: null }),
      // A copy, as the host port returns one: later writes never reach a snapshot already read.
      getBook: async (id) => structuredClone(books.find((book) => book.id === id)),
      listCollections: async () => collections,
      booksInCollection: async (collectionId) =>
        books.filter((book) => book.collectionId === collectionId).map((book) => book.id),
      getBookStats: async (bookId) => bookStats.find((stats) => stats.bookId === bookId),
      listBookStats: async () => bookStats,
      getStatsOverview: async () =>
        seed.statsOverview ?? {
          totalMs: bookStats.reduce((total, stats) => total + stats.totalMs, 0),
          daily: {},
          booksReading: bookStats.filter((stats) => stats.status === "reading").length,
          booksFinished: bookStats.filter((stats) => stats.status === "finished").length,
        },
      editBookMetadata: async (bookId, patch) => {
        const book = books.find((entry) => entry.id === bookId);
        if (!book)
          throw new Error(
            `unknown book id: ${bookId} — ids come from list_books; in a book thread just omit bookId for the current book, never guess from a title`,
          );
        if (patch.title !== undefined) book.title = patch.title;
        if (patch.author !== undefined) book.author = patch.author;
        book.updatedAt = new Date().toISOString();
      },
      getBookMetadata: async (bookId) => {
        const book = books.find((entry) => entry.id === bookId);
        if (!book) return null;
        const fields = [...(metadata.get(bookId)?.entries() ?? [])].map(([field, sources]) => {
          const candidates = [...sources.entries()]
            .sort(([a], [b]) => sourceRank(a) - sourceRank(b) || a.localeCompare(b))
            .map(([source, value]) => ({ source: source as MetadataSource, value, updatedAt: "2026-01-01T00:00:00Z" }));
          return { field, value: candidates[0]!.value, source: candidates[0]!.source, candidates };
        });
        return { bookId, fields, tags: [...(book.tags ?? [])], rating: book.rating ?? null, extractedVersion: 1 };
      },
      editBookFields: async (bookId, change) => {
        const book = books.find((entry) => entry.id === bookId);
        if (!book) throw new AppError("library/book-not-found", `unknown book id: ${bookId}`);
        for (const [field, value] of Object.entries(checkedMetadataFields(change.fields ?? {}, { allowNull: true }))) {
          setFieldValue(metadata, bookId, field, "user", value);
          if (field === "series") book.series = (value as string | null) ?? undefined;
          if (field === "seriesIndex") book.seriesIndex = (value as number | null) ?? undefined;
          if (field === "authors" && Array.isArray(value)) book.author = value.join(", ");
        }
        for (const field of change.reset ?? []) metadata.get(bookId)?.get(field)?.delete("user");
        return deps.library.getBookMetadata(bookId);
      },
      changeBookTags: async (bookIds, change) => {
        for (const bookId of bookIds) {
          const book = books.find((entry) => entry.id === bookId);
          if (!book) throw new AppError("library/book-not-found", `unknown book id: ${bookId}`);
          const remove = new Set((change.remove ?? []).map(tagKey));
          const tags = (book.tags ?? []).filter((name) => !remove.has(tagKey(name)));
          for (const raw of change.add ?? []) {
            const name = checkedTagName(raw);
            if (tags.some((existing) => tagKey(existing) === tagKey(name))) continue;
            const spelled = books.flatMap((entry) => entry.tags ?? []).find((other) => tagKey(other) === tagKey(name));
            tags.push(spelled ?? name);
          }
          book.tags = tags.sort((a, b) => a.localeCompare(b));
        }
      },
      rateBook: async (bookId, rating) => {
        const book = books.find((entry) => entry.id === bookId);
        if (!book) throw new AppError("library/book-not-found", `unknown book id: ${bookId}`);
        book.rating = checkedRating(rating) ?? undefined;
      },
      listTags: async () => {
        const counts = new Map<string, { name: string; bookCount: number }>();
        for (const name of books.flatMap((book) => book.tags ?? [])) {
          const entry = counts.get(tagKey(name)) ?? { name, bookCount: 0 };
          entry.bookCount++;
          counts.set(tagKey(name), entry);
        }
        return [...counts.values()].sort((a, b) => a.name.localeCompare(b.name));
      },
      renameTag: async (from, to) => {
        const target = checkedTagName(to);
        for (const book of books) {
          if (!(book.tags ?? []).some((name) => tagKey(name) === tagKey(from))) continue;
          const kept = (book.tags ?? []).filter(
            (name) => tagKey(name) !== tagKey(from) && tagKey(name) !== tagKey(target),
          );
          book.tags = [...kept, target].sort((a, b) => a.localeCompare(b));
        }
        for (const book of books)
          book.tags = book.tags?.map((name) => (tagKey(name) === tagKey(target) ? target : name));
      },
      removeTag: async (name) => {
        for (const book of books) book.tags = book.tags?.filter((tag) => tagKey(tag) !== tagKey(name));
      },
      listMetadataProviders: async () =>
        providers.map(({ providerId, name, fields, automatic }) => ({ providerId, name, fields, automatic })),
      lookUpBookMetadata: async (providerId, bookId) => {
        const provider = providers.find((entry) => entry.providerId === providerId);
        if (!provider) throw new AppError("plugin/service-unavailable", `No active metadata provider ${providerId}`);
        if (!books.some((book) => book.id === bookId))
          throw new AppError("library/book-not-found", `unknown book id: ${bookId}`);
        const found = checkedMetadataFields(provider.results[bookId] ?? {}, {
          allowNull: false,
          namespace: providerId,
        });
        for (const sources of metadata.get(bookId)?.values() ?? []) sources.delete(`plugin:${providerId}`);
        for (const [field, value] of Object.entries(found))
          setFieldValue(metadata, bookId, field, `plugin:${providerId}`, value);
        return Object.keys(found).length;
      },
      setBookStarred: async (bookId, starred) => {
        const book = books.find((entry) => entry.id === bookId);
        if (!book)
          throw new Error(
            `unknown book id: ${bookId} — ids come from list_books; in a book thread just omit bookId for the current book, never guess from a title`,
          );
        book.starred = starred;
      },
      setBookFinished: async (bookId, finished) => {
        const book = books.find((entry) => entry.id === bookId);
        if (!book)
          throw new Error(
            `unknown book id: ${bookId} — ids come from list_books; in a book thread just omit bookId for the current book, never guess from a title`,
          );
        book.status = finished ? "finished" : "reading";
      },
      classifyBookIfUnclassified: async (bookId, narrativity, _signal, spoilerSensitive) => {
        const book = books.find((entry) => entry.id === bookId);
        if (!book)
          throw new Error(
            `unknown book id: ${bookId} — ids come from list_books; in a book thread just omit bookId for the current book, never guess from a title`,
          );
        book.narrativity ??= narrativity;
        book.spoilerSensitive ??= spoilerSensitive;
        return book.narrativity;
      },
      removeBook: async (bookId) => {
        const index = books.findIndex((entry) => entry.id === bookId);
        if (index < 0)
          throw new Error(
            `unknown book id: ${bookId} — ids come from list_books; in a book thread just omit bookId for the current book, never guess from a title`,
          );
        books.splice(index, 1);
      },
      removeBooks: async (bookIds) => {
        const ids = new Set(bookIds);
        for (let i = books.length - 1; i >= 0; i--) if (ids.has(books[i].id)) books.splice(i, 1);
        return { bookIds: [...ids], committed: true, files: { status: "released" } };
      },
      retryBookRemovalCleanup: async (bookIds) => ({
        bookIds,
        files: books.some((book) => bookIds.includes(book.id))
          ? { status: "pending", errorCode: "library/book-reappeared" }
          : { status: "released" },
      }),
      createCollection: async (name) => {
        const collection: CollectionSummary = {
          id: `collection-${++collectionCounter}`,
          name,
          createdAt: new Date().toISOString(),
        };
        collections.push(collection);
        return collection;
      },
      renameCollection: async (collectionId, name) => {
        const collection = collections.find((entry) => entry.id === collectionId);
        if (!collection) throw new Error(`unknown collection: ${collectionId}`);
        collection.name = name;
      },
      removeCollection: async (collectionId) => {
        const index = collections.findIndex((entry) => entry.id === collectionId);
        if (index < 0) throw new Error(`unknown collection: ${collectionId}`);
        collections.splice(index, 1);
        for (const book of books) {
          if (book.collectionId === collectionId) book.collectionId = null;
        }
      },
      assignBooksToCollection: async (bookIds, collectionId) => {
        const ids = new Set(bookIds);
        for (const book of books) {
          if (ids.has(book.id)) book.collectionId = collectionId;
        }
      },
    },
    bookmarks: {
      list: async (filter) =>
        structuredClone(stores.bookmarks.filter((bookmark) => !filter?.bookId || bookmark.bookId === filter.bookId)),
      create: async (input) => {
        const at = new Date().toISOString();
        const bookmark: Bookmark = {
          id: `bookmark-${stores.bookmarks.length + 1}`,
          ...input,
          createdAt: at,
          updatedAt: at,
        };
        stores.bookmarks.push(bookmark);
        return structuredClone(bookmark);
      },
      rename: async ({ id }, name) => {
        const bookmark = stores.bookmarks.find((entry) => entry.id === id);
        if (!bookmark) throw new AppError("bookmarks/not-found", `bookmark not found: ${id}`);
        bookmark.name = name.trim();
      },
      remove: async ({ id }) => {
        const index = stores.bookmarks.findIndex((entry) => entry.id === id);
        if (index >= 0) stores.bookmarks.splice(index, 1);
      },
    },
    reminders: {
      list: async () => structuredClone(stores.reminders),
      create: async (fields) => {
        const at = new Date().toISOString();
        const reminder: Reminder = {
          id: `reminder-${stores.reminders.length + 1}`,
          ...structuredClone(fields),
          enabled: true,
          origin: "agent",
          createdAt: at,
          updatedAt: at,
          ...(fields.schedule.kind === "once" ? { nextAt: fields.schedule.at } : {}),
        };
        stores.reminders.push(reminder);
        return structuredClone(reminder);
      },
      update: async (id, fields) => {
        const index = stores.reminders.findIndex((entry) => entry.id === id);
        if (index < 0) throw new AppError("reminders/not-found", `reminder not found: ${id}`);
        const { note: _note, bookId: _bookId, ...kept } = stores.reminders[index]!;
        stores.reminders[index] = { ...kept, ...structuredClone(fields), updatedAt: new Date().toISOString() };
        return structuredClone(stores.reminders[index]!);
      },
      setEnabled: async (id, enabled) => {
        const reminder = stores.reminders.find((entry) => entry.id === id);
        if (!reminder) throw new AppError("reminders/not-found", `reminder not found: ${id}`);
        reminder.enabled = enabled;
      },
      remove: async (id) => {
        const index = stores.reminders.findIndex((entry) => entry.id === id);
        if (index >= 0) stores.reminders.splice(index, 1);
      },
    },
    annotations: {
      inspectAnnotation: async (id) => annotationMutations.inspect(id),
      applyChanges: async (changes, signal) => {
        if (signal?.aborted) throw new AppError("annotations/cancelled", "Cancelled before annotation commit");
        return annotationMutations.apply(changes);
      },
      pageAnnotations: async (input) => annotationPageFixture(annotations, input),
      getAnnotation: async (id) => annotations.find((annotation) => annotation.id === id) ?? null,
      listAnnotations: async (filter) =>
        annotations.filter(
          (a) =>
            (!filter?.bookId || a.bookId === filter.bookId) &&
            (!filter?.kind || a.kind === filter.kind) &&
            (!filter?.query || annotationText(a).includes(filter.query)),
        ),
      createHighlight: async ({ bookId, text, anchor, chapter, color, style, range }, signal) => {
        const source =
          range === undefined
            ? undefined
            : await prepareMemoryAnnotationSource(
                deps.bookText.readRange,
                { bookId, text, anchor, chapter, range },
                signal,
              );
        signal?.throwIfAborted();
        const now = new Date().toISOString();
        const highlight: AnnotationItem = {
          kind: "highlight",
          id: `annotation-${++annotationCounter}`,
          bookId,
          text,
          anchor: source?.cfi ?? anchor,
          ...(source ? { range: source } : {}),
          chapterHref: chapter,
          color: color ?? "yellow",
          style: style ?? "highlight",
          createdAt: now,
          updatedAt: now,
        };
        annotations.push(highlight);
        annotationMutations.touch(highlight.id);
        return highlight;
      },
      createNote: async ({ bookId, body, quotedText, anchor, chapter, range }, signal) => {
        const source =
          range === undefined
            ? undefined
            : await prepareMemoryAnnotationSource(
                deps.bookText.readRange,
                { bookId, text: quotedText ?? "", anchor, chapter, range },
                signal,
              );
        signal?.throwIfAborted();
        const now = new Date().toISOString();
        const note: AnnotationItem = {
          kind: "note",
          id: `annotation-${++annotationCounter}`,
          bookId,
          body,
          quotedText,
          anchor: source?.cfi ?? anchor,
          ...(source ? { range: source } : {}),
          chapterHref: chapter,
          createdAt: now,
          updatedAt: now,
        };
        annotations.push(note);
        annotationMutations.touch(note.id);
        return note;
      },
      recordAsk: async (input) => {
        stores.asks.push(input);
      },
    },
    // Through the port, so a host that reads the book for real gives the reader its version too.
    reader: createMemoryReader(
      books[0]?.id,
      stores.readerRequests,
      async (bookId) => {
        // The reader asks while these ports are still being assembled: answer once they exist.
        await Promise.resolve();
        return stores.chapters.has(bookId) ? (await deps.bookText.getNavigationToc(bookId)).contentVersion : "fixture";
      },
      async (range) => (await deps.bookText.readRange({ range, limit: 12000, contextChars: 0 })).text,
    ),
    interactions: {
      request: async (request) => {
        stores.interactions.push(request);
        if (request.kind === "permission" && request.action === "reveal-spoilers") {
          return seed.spoilerAccess === "approve"
            ? { optionId: "approve", text: "Approved" }
            : { optionId: "decline", text: "Declined" };
        }
        if (
          request.kind === "permission" &&
          request.action === "turn-off-spoiler-protection" &&
          seed.spoilerProtectionOff === "decline"
        ) {
          return { optionId: "decline", text: "Declined" };
        }
        if (request.kind === "permission") {
          return { optionId: "approve", text: "Approved" };
        }
        if (request.kind === "form") return { cancelled: true };
        const option = request.options[0];
        return { optionId: option?.id, text: option?.label };
      },
    },
    conversations: {
      // Read-only, as in the product: the host writes (see testing/transcript-host).
      load: async (key) => structuredClone(stores.turns.get(key) ?? []),
      searchTurns: async ({ queries, threadKey, limit, includeAttachments }) => {
        // 与产品端口同一套匹配核心（searchTurnRecords）——匹配语义在
        // 接缝两侧不许漂移，eval 不许替产品圆谎。
        const pool: Array<TurnRecord & { threadKey: string }> = [];
        for (const [key, list] of stores.turns) {
          if (threadKey && key !== threadKey) continue;
          for (const turn of list)
            pool.push({
              ...turn,
              threadKey: key,
              attachments: includeAttachments === false ? undefined : turn.attachments,
            });
        }
        return searchTurnRecords(pool, queries, limit ?? 20);
      },
      getInsights: async (key) => stores.insights.get(key),
      putInsights: async (key, summary) => {
        stores.insights.set(key, summary);
      },
      clearInsights: async (key) => {
        stores.insights.delete(key);
      },
      // The product's rule over the same transcript store: a global thread with
      // a user message and no title, most recently active first.
      untitledThreads: async ({ limit, threadKey }) => {
        const out: UntitledThread[] = [];
        const keys = [...stores.turns.keys()].filter(
          (key) => key.startsWith("global:") && !stores.titles.has(key) && (!threadKey || key === threadKey),
        );
        const lastAt = (key: string) => {
          const turns = stores.turns.get(key) ?? [];
          return turns[turns.length - 1]?.createdAt ?? "";
        };
        for (const key of keys.sort((a, b) => lastAt(b).localeCompare(lastAt(a)))) {
          if (out.length >= limit) break;
          const turns = stores.turns.get(key) ?? [];
          const user = turns.find((turn) => turn.role === "user" && turn.content.trim());
          if (!user?.id) continue;
          const assistant = turns.find((turn) => turn.role === "assistant" && turn.content.trim());
          out.push({ threadKey: key, messageId: user.id, userText: user.content, assistantText: assistant?.content });
        }
        return out;
      },
      titleThread: async (key, title, messageId) => {
        if (stores.turns.get(key)?.some((turn) => turn.id === messageId)) stores.titles.set(key, title);
      },
    },
    profile: createProfileFixture(stores.profile, stores.memories),
    entityRegistry,
    identityConsolidation,
    memory: {
      pageMemories: (input) => pageMemoryRows(stores.memories, input),
      searchMemories: async (filter) => {
        const scopes = new Set<string>(filter.scopes);
        return stores.memories
          .filter(
            (memory) =>
              isActive(memory) &&
              scopes.has(memory.scope) &&
              (!filter.query || matchesMemoryQuery(memory.content, filter.query)),
          )
          .sort(
            (a, b) =>
              Number(b.pinned ?? false) - Number(a.pinned ?? false) ||
              b.importance - a.importance ||
              b.updatedAt.localeCompare(a.updatedAt),
          )
          .slice(0, filter.limit ?? 50);
      },
      saveMemory: async (input) => {
        stores.savedMemoryInputs.push(input);
        const now = new Date().toISOString();
        const record: MemoryRecord = {
          id: `mem-${++memoryCounter}`,
          scope: input.scope,
          kind: input.kind,
          content: input.content,
          // 初始低置信（doc §4）；显式 remember 比提炼略高
          importance: input.origin === "agent" ? 0.5 : 0.35,
          evidenceCount: 1,
          createdAt: now,
          updatedAt: now,
        };
        stores.memories.push(record);
        return record;
      },
      findMemoriesByContent: async ({ scopes, contents }) => {
        const found: MemoryRecord[] = [];
        for (const scope of new Set(scopes))
          for (const text of new Set(contents.map(canonicalMemoryContent).filter(Boolean))) {
            const match = stores.memories.find(
              (memory) => isActive(memory) && memory.scope === scope && canonicalMemoryContent(memory.content) === text,
            );
            if (match) found.push(structuredClone(match));
          }
        return found;
      },
      ...createMemoryMaintenanceFixture(stores.memories, memoryManagement),
    },
    bookText: {
      listReferences: async () => {
        throw new AppError("library/content-unavailable", "Fixture has no book reference documents");
      },
      listImages: async () => {
        throw new AppError("library/content-unavailable", "Fixture has no book image documents");
      },
      readImageInput: async () => {
        throw new AppError("library/content-unavailable", "Fixture has no decoded image inputs");
      },
      openImageResource: async () => {
        throw new AppError("library/content-unavailable", "Fixture has no book images");
      },
      readReference: async () => {
        throw new AppError("library/content-unavailable", "Fixture has no book reference documents");
      },
      preparation: createMemoryTextPreparation(stores.chapters),
      ...bookNavigation,
      getTextState: async (bookId) => {
        const chapters = stores.chapters.get(bookId);
        return {
          bookId,
          contentVersion: "fixture",
          status: chapters ? "ready" : "unprepared",
          text: chapters ? (chapters.some((chapter) => chapter.text.length > 0) ? "available" : "textless") : "unknown",
          chapterCount: chapters?.length ?? 0,
          progress: null,
        };
      },
      getToc: async (bookId) => {
        const chapters = stores.chapters.get(bookId) ?? [];
        return chapters.map<ChapterRef>((chapter, index) => ({
          index,
          title: chapter.title,
          chars: chapter.text.length,
          hrefs: chapter.hrefs,
          blocks: (chapter.layout ?? plainTextLayout(chapter.text)).paragraphs.length,
          unit: chapter.layout?.unit ?? "paragraph",
        }));
      },
      getChapterText: async (bookId, chapterIndex) => stores.chapters.get(bookId)?.[chapterIndex]?.text,
      getChapterLayout: async (bookId, chapterIndex) => {
        const chapter = stores.chapters.get(bookId)?.[chapterIndex];
        return chapter && (chapter.layout ?? plainTextLayout(chapter.text));
      },
      searchText: async ({ queries, bookId, throughChapterIndex, limit }) => {
        const results: BookTextHit[] = [];
        for (const [id, chapters] of stores.chapters) {
          if (bookId && id !== bookId) continue;
          if (throughChapterIndex !== undefined && !bookId) {
            throw new Error("throughChapterIndex requires a specific book");
          }
          const searchable =
            throughChapterIndex === undefined
              ? chapters
              : chapters.slice(0, Math.max(0, Math.floor(throughChapterIndex) + 1));
          for (const hit of searchChapters(searchable, queries, limit ?? 16)) {
            results.push({ bookId: id as Id, ...hit });
          }
        }
        return results.slice(0, limit ?? 16);
      },
    },
    bookMemory: createBookMemoryFixture(stores.chapterDigests, bookClassification),
    settings: {
      getModelCatalog: async (query) => ({
        provider: query.provider,
        revision: 1,
        refreshing: false,
        checkedAt: null,
        errorCode: null,
        models: [],
        total: 0,
        offset: query.offset ?? 0,
        nextOffset: null,
      }),
      refreshModelCatalog: async (provider) => ({
        provider,
        revision: 2,
        refreshing: false,
        checkedAt: Date.now(),
        errorCode: null,
        models: [],
        total: 0,
        offset: 0,
        nextOffset: null,
      }),
      resetReading: async () => {
        throw new AppError("ui/unavailable", "Attach a reading reset fixture");
      },
      getSettings: async (query) => querySettings(stores.settings, query, stores.bookSettings),
      getSettingOptions: async (query) => {
        const snapshot = querySettings(stores.settings, { target: query.target }, stores.bookSettings);
        const setting = snapshot.settings.find((entry) => entry.path === query.path);
        if (!setting) throw new AppError("settings/options-invalid", "Unknown fixture setting");
        return pageSettingOptions(setting.options ?? [], snapshot.revision, query);
      },
      updateSettings: async (changes) => {
        const result = applySettingChanges(stores.settings, changes, stores.bookSettings);
        stores.settings = result.settings;
        stores.bookSettings = result.bookSettings;
        return {
          changed: result.changed,
          settings: querySettings(stores.settings),
        };
      },
    },
  };
  deps.profile.getProfileContext = identityConsolidation.context;
  deps.profile.inspectProfileContext = identityConsolidation.inspect;
  return { deps, stores };
}
import { createMemoryReader, type ReaderRequest } from "./reader";
