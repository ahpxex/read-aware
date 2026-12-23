/**
 * 运行时对应用数据的全部视图 —— 依赖倒置的边界。
 * agent 包不接触任何具体存储；apps/web 将来用它的投影（IndexedDB / SQLite）
 * 实现这些端口，测试用内存假实现。方法都是异步的，为的是不限定实现形态。
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type {
  AnnotationItem,
  BookFormat,
  BookStats,
  ChapterRef as CoreChapterRef,
  CollectionSummary,
  HighlightColor,
  HighlightItem,
  HighlightStyle,
  Id,
  NoteItem,
  ReadingStatus,
  StatsOverview,
} from "@read-aware/core";
import type {
  AgentSettingChange,
  AgentSettingsQuery,
  AgentSettingsSnapshot,
  AgentSettingsUpdateResult,
} from "./settings";
import type { ThreadScope } from "./thread-scope";
import type { ChapterDigest, MemoryRecord, MemoryScope, MemoryKind, MemoryQuery } from "@read-aware/core";
export type {
  DigestFlavor,
  DigestCharacter,
  DigestRelation,
  ChapterDigest,
  MemoryRecord,
  MemoryScope,
  MemoryKind,
  MemoryStatus,
} from "@read-aware/core";

// 标注读模型：直接用 @read-aware/core 的 canonical 判别联合（read-models.ts）
// —— 与插件面、产品面同一套形状，漂移在类型层就报错。
export type { AnnotationItem } from "@read-aware/core";
export type AnnotationKind = AnnotationItem["kind"];

/**
 * 给模型的书目视图：BookSummary × ReadingState 的组合投影。字段与
 * canonical 读模型同名同义 —— progressPercent 0..100。
 */
export interface BookOverview {
  id: Id;
  title: string;
  author?: string;
  format?: BookFormat;
  starred?: boolean;
  collectionId?: string | null;
  /** 阅读进度 0..100（与 ReadingState.progressPercent 同义）。 */
  progressPercent?: number;
  status?: ReadingStatus;
  /** Digest organization: people/events versus concepts. Independent of spoilers. */
  narrativity?: "narrative" | "expository";
  /** Protect fictional plot revelations; factual history/biography is false. */
  spoilerSensitive?: boolean;
  /**
   * Where a folder import found the file: the picked folder's name and the
   * path below it (`Books/Sci-fi/Dune.epub`). Absent for books imported one by one.
   */
  sourcePath?: string;
  /** Original file name and size in bytes; absent on virtual books. */
  fileName?: string;
  fileSize?: number;
  /**
   * Whether the book's file is on this device; absent on virtual books. False
   * means a shelf entry (title, cover, progress) whose bytes were never fetched
   * here: the book opens only if sync can still retrieve them.
   */
  fileOnDevice?: boolean;
  /** How many highlights, notes and questions the book carries. */
  annotationCount?: number;
  /** The user's own rating, 0.5 to 5 stars. */
  rating?: number;
  tags?: string[];
  series?: string;
  seriesIndex?: number;
  /** What the book files under by author ("Herbert, Frank"), when it has a sort name. */
  authorSort?: string;
  addedAt?: string;
  updatedAt?: string;
  lastOpenedAt?: string;
}

/** An active plugin metadata provider the agent can look books up with. */
export interface MetadataProviderSummary {
  providerId: string;
  name: string;
  /** Extension field keys it declares (`<providerId>.<key>`). */
  fields: string[];
  /** Whether it already looks up every newly imported book. */
  automatic: boolean;
}

export interface TurnAttachment {
  /** Exact reader-selected book text. */
  text: string;
  /** CFI or another host-native location anchor. */
  anchor?: string;
  /** Chapter href captured with the selection. */
  chapter?: string;
}

/** Words of an earlier reply the reader quoted in a turn. They are the assistant's own, never book text. */
export interface TurnQuote {
  text: string;
}

/** References only: pixel payloads never enter persisted turns or sync events. */
export type TurnImage =
  | { kind: "local"; cacheKey: string; name: string }
  | { kind: "web"; url: string; thumbnailUrl?: string; name: string };

export interface TurnRecord {
  /**
   * Host message identity (the chat surface's message id). The runtime uses it
   * only to separate the current turn (`SendTurnInput.turnId`) from history.
   */
  id?: string;
  images?: TurnImage[];
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  /** User-turn context preserved separately from authored message text. */
  attachments?: TurnAttachment[];
  /** Words of earlier replies this user turn quotes. */
  quotes?: TurnQuote[];
}

export interface LibraryPort {
  listDuplicates(
    query?: import("@read-aware/core").DuplicateBookQuery,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").DuplicateBookPage>;
  previewMerge(bookId: string, signal?: AbortSignal): Promise<import("@read-aware/core").BookMergePreview | null>;
  mergeDuplicates(
    input: import("@read-aware/core").BookMergeRequest,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").BookMergeReceipt>;
  resolveBookId(bookId: string, signal?: AbortSignal): Promise<string | null>;
  getEnrichment(bookId: string, signal?: AbortSignal): Promise<import("@read-aware/core").BookEnrichmentSnapshot>;
  getContentState(bookId: string, signal?: AbortSignal): Promise<import("@read-aware/core").BookContentState>;
  /** Whether each book can be opened here; no ids = the books whose file is not on this device. */
  checkBookFiles(
    bookIds?: readonly string[],
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").BookFileCheckResult>;
  /**
   * Export books' original files where the user chooses in a native dialog:
   * one book through the save dialog, several into a folder. Rejects with
   * library/export-busy while another export's dialog is open.
   */
  exportBookFiles(
    bookIds: readonly string[],
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").BookExportReceipt>;
  retryEnrichment(bookId: string, signal?: AbortSignal): Promise<import("@read-aware/core").BookEnrichmentReceipt>;
  startImportResource(
    threadKey: string,
    id: string,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").BookImportTaskSnapshot>;
  getImportTask(
    threadKey: string,
    taskId: string,
    waitMs?: number,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").BookImportTaskSnapshot>;
  listImportTasks(threadKey: string): Promise<import("@read-aware/core").BookImportTaskSnapshot[]>;
  cancelImportTask(threadKey: string, taskId: string): Promise<import("@read-aware/core").BookImportTaskSnapshot>;
  listBookFormats(): Promise<import("@read-aware/core").BookFormatCapability[]>;
  inspectResource(
    threadKey: string,
    id: string,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").BookInspection>;
  listBooks(): Promise<BookOverview[]>;
  listBookRemovalCleanup(
    query?: import("@read-aware/core").BookRemovalCleanupQuery,
  ): Promise<import("@read-aware/core").BookRemovalCleanupPage>;
  getBook(bookId: Id): Promise<BookOverview | undefined>;
  /** These books, those of them that exist: what a tool that names its books reads instead of the whole shelf. */
  getBooks(bookIds: readonly Id[]): Promise<BookOverview[]>;
  /** How many books the shelf holds, in all and in each collection that has any, without reading them. */
  countBooks(): Promise<{ books: number; collections: Record<string, number> }>;
  listCollections(): Promise<CollectionSummary[]>;
  getBookStats(bookId: Id): Promise<BookStats | undefined>;
  getReadingTime(
    query?: import("@read-aware/core").ReadingTimeQuery,
  ): Promise<import("@read-aware/core").ReadingTimeSnapshot>;
  getReadingInsights(
    query?: import("@read-aware/core").ReadingInsightsQuery,
  ): Promise<import("@read-aware/core").ReadingInsights>;
  listBookStats(): Promise<BookStats[]>;
  getStatsOverview(): Promise<StatsOverview>;
  editBookMetadata(bookId: Id, patch: { title?: string; author?: string }): Promise<void>;
  /** Resolved descriptive metadata, tags and rating (docs/features/book-metadata.md). */
  getBookMetadata(bookId: Id): Promise<import("@read-aware/core").BookMetadataRecord | null>;
  /** The user's values: set (null = explicitly empty) or reset to automatic. */
  editBookFields(
    bookId: Id,
    change: { fields?: Record<string, unknown>; reset?: string[] },
  ): Promise<import("@read-aware/core").BookMetadataRecord | null>;
  changeBookTags(bookIds: Id[], change: { add?: string[]; remove?: string[] }): Promise<void>;
  rateBook(bookId: Id, rating: number | null): Promise<void>;
  listTags(): Promise<import("@read-aware/core").TagSummary[]>;
  renameTag(from: string, to: string): Promise<void>;
  removeTag(name: string): Promise<void>;
  listMetadataProviders(): Promise<MetadataProviderSummary[]>;
  /** Look a book up with a provider and record what it found; resolves to the number of fields found. */
  lookUpBookMetadata(providerId: string, bookId: Id, signal?: AbortSignal): Promise<number>;
  setBookStarred(bookId: Id, starred: boolean): Promise<void>;
  setBookFinished(bookId: Id, finished: boolean): Promise<void>;
  /**
   * Atomically fill only an unclassified book; return the actual persisted
   * flavor when another caller won. Internal pipeline, not a user edit tool.
   */
  classifyBookIfUnclassified(
    bookId: Id,
    narrativity: "narrative" | "expository",
    signal?: AbortSignal,
    spoilerSensitive?: boolean,
  ): Promise<"narrative" | "expository">;
  removeBook(bookId: Id): Promise<void>;
  removeBooks(bookIds: Id[]): Promise<import("@read-aware/core").BookRemovalReceipt>;
  retryBookRemovalCleanup(bookIds: Id[]): Promise<import("@read-aware/core").BookFileReleaseReceipt>;
  createCollection(name: string): Promise<CollectionSummary>;
  renameCollection(collectionId: string, name: string): Promise<void>;
  removeCollection(collectionId: string): Promise<void>;
  assignBooksToCollection(bookIds: Id[], collectionId: string | null): Promise<void>;
}

export interface AnnotationsPort {
  inspectAnnotation(annotationId: Id): Promise<import("@read-aware/core").AnnotationSnapshot | null>;
  applyChanges(
    changes: import("@read-aware/core").AnnotationMutation[],
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").AnnotationCommitResult>;
  pageAnnotations(
    input?: import("@read-aware/core").AnnotationPageQuery,
  ): Promise<import("@read-aware/core").AnnotationPage>;
  getAnnotation(annotationId: Id): Promise<AnnotationItem | null>;
  /** One bounded read (the domain's `queries.list`): at most one page of 100 items,
   * fewer under the 1 MiB page budget, rejecting with `annotations/read-budget-exceeded`
   * when more match. A tool that can see a larger collection must use
   * `pageAnnotations` and follow `nextCursor`. */
  listAnnotations(filter?: { bookId?: Id; query?: string; kind?: AnnotationKind }): Promise<AnnotationItem[]>;
  createHighlight(
    input: {
      bookId: Id;
      range?: import("@read-aware/core").BookTextRange;
      text: string;
      anchor?: string;
      chapter?: string;
      color?: HighlightColor;
      style?: HighlightStyle;
    },
    signal?: AbortSignal,
  ): Promise<HighlightItem>;
  createNote(
    input: {
      bookId: Id;
      range?: import("@read-aware/core").BookTextRange;
      body: string;
      quotedText?: string;
      anchor?: string;
      chapter?: string;
    },
    signal?: AbortSignal,
  ): Promise<NoteItem>;
}

/** Ambient capability metadata only; no text, locations or provider labels. */
export type ReaderToolContext = {
  bookId: string | null;
  session: boolean;
  ready: boolean;
  selection: boolean;
  controls: boolean;
  panels: boolean;
  modes: boolean;
  playback: boolean;
  imageBookId: string | null;
};

export interface ReaderPort {
  /** Synchronous host snapshot used for discovery and immediately before tool
   * dispatch. Omitted by non-product adapters: readiness remains unknown. */
  toolContext?(): ReaderToolContext;
  focus(
    target: import("@read-aware/core").ReaderFocusTarget,
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReaderFocusReceipt>;
  openImage(
    input: import("@read-aware/core").BookImageQuery & { throughChapterIndex?: number },
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReaderImageOpenReceipt>;
  getImage(): Promise<import("@read-aware/core").ReaderImageSnapshot | null>;
  controlImage(
    request: import("@read-aware/core").ReaderImageRequest,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").ReaderImageReceipt>;
  previewReference(
    ownerKey: string,
    input: import("@read-aware/core").BookReferenceQuery & { throughChapterIndex?: number },
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReaderReferencePreviewReceipt>;
  closeReferencePreview(
    ownerKey: string,
    id: string,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").ReaderReferenceCloseReceipt>;
  selectRange(
    range: import("@read-aware/core").BookTextRange,
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingSelectionReceipt>;
  listEmphasis(): Promise<import("@read-aware/core").ReadingEmphasisSnapshot[]>;
  putEmphasis(
    input: import("@read-aware/core").ReadingEmphasisWrite,
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingEmphasisReceipt>;
  removeEmphasis(
    input: import("@read-aware/core").ReadingEmphasisRef,
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingEmphasisRemoval>;
  clearSelection(
    expectedId: string,
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingSelectionReceipt>;
  getPanels(): Promise<import("@read-aware/core").ReaderPanelsSnapshot | null>;
  setPanel(
    panel: import("@read-aware/core").ReaderPanel,
    open: boolean,
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReaderPanelReceipt>;
  setPanelWidth(
    panel: import("@read-aware/core").ResizableReaderPanel,
    width: number,
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReaderPanelReceipt>;
  setControls(
    visible: boolean,
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingControlsReceipt>;
  configureMode(
    input: import("@read-aware/core").ReadingModeConfiguration,
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingModeReceipt>;
  returnToMode(
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingNavigationReceipt>;
  stepMode(
    direction: "next" | "previous",
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingModeStepReceipt>;
  controlPlayback(
    action: "start" | "stop",
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingPlaybackReceipt>;
  getSession(): Promise<import("@read-aware/core").ReadingSessionSnapshot>;
  /** Resolves only after the desktop renderer reports its actual location. */
  openBook(bookId: Id, signal?: AbortSignal): Promise<import("@read-aware/core").ReadingNavigationReceipt>;
  /** Opens the target book when needed, then navigates to the supplied locator. */
  goTo(
    target: import("@read-aware/core").ReadingTarget,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").ReadingNavigationReceipt>;
  back(
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingNavigationReceipt>;
  forward(
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingNavigationReceipt>;
  step(
    direction: import("@read-aware/core").ReadingStep,
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingNavigationReceipt>;
  reload(
    signal?: AbortSignal,
    guard?: import("@read-aware/core").ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingNavigationReceipt>;
  close(signal?: AbortSignal, guard?: import("@read-aware/core").ReadingSessionGuard): Promise<void>;
}

/** Library bookmarks: named reading targets (packages/core/src/bookmarks.ts). */
export interface BookmarksPort {
  /** Oldest first, for one book or (no id) the whole library. */
  list(filter?: { bookId?: Id }): Promise<import("@read-aware/core").Bookmark[]>;
  create(input: {
    bookId: Id;
    name: string;
    kind: import("@read-aware/core").BookmarkKind;
    target: import("@read-aware/core").BookmarkTarget;
    chapterHref?: string;
  }): Promise<import("@read-aware/core").Bookmark>;
  rename(bookmark: { id: Id; bookId: Id }, name: string): Promise<void>;
  remove(bookmark: { id: Id; bookId: Id }): Promise<void>;
}

export interface UserInteractionOption {
  /** Stable semantic id returned to the model, distinct from the display label. */
  id: string;
  label: string;
  description?: string;
}

/** Every operation the host asks the reader to approve; the host words each one. */
export const USER_PERMISSION_ACTIONS = [
  "delete-book",
  "delete-books",
  "delete-collection",
  "delete-annotation",
  "delete-bookmark",
  "manage-memory",
  "classify-book",
  "generate-book-graph",
  "clear-conversation",
  "sync-now",
  "manage-schedule",
  "access-book-file",
  "import-resource",
  "merge-books",
  "plugin-tool",
  "atomic-transaction",
  "manage-job",
  "download-resource",
  "complete-onboarding",
  "update-profile",
  "manage-entity",
  "reveal-spoilers",
  "turn-off-spoiler-protection",
] as const;

export type UserPermissionAction = (typeof USER_PERMISSION_ACTIONS)[number];

type UserInteractionBase = {
  /** Globally unique for the lifetime of the tool call. */
  id: string;
  threadKey: string;
};

export type UserInteractionRequest = UserInteractionBase &
  (
    | ({ kind: "form" } & import("@read-aware/core").InteractionForm)
    | {
        kind: "question";
        question: string;
        options: UserInteractionOption[];
        /** The host renders a free-form answer alongside the supplied choices. */
        allowCustom: boolean;
      }
    | {
        kind: "permission";
        action: UserPermissionAction;
        /** Human-readable object name; the host localizes the surrounding warning. */
        subject: string;
        maxChapters?: number;
        onboardingSeeds?: import("@read-aware/core").OnboardingSeed[];
      }
  );

export interface UserInteractionAnswer {
  /** Structured form answers only. These are data, never approval tickets. */
  values?: import("@read-aware/core").InteractionFormValues;
  /** One of the request option ids, `approve`/`decline`, or absent for custom text. */
  optionId?: string;
  text?: string;
  /** The user skipped the question or the hosting turn was cancelled. */
  cancelled?: boolean;
}

/**
 * Suspension point between a running tool and the chat UI. The implementation
 * owns only resolver lifecycle; the tool streams the request/answer payloads
 * through pi's normal tool-update events so persistence stays in the chat seam.
 */
export interface UserInteractionPort {
  request(request: UserInteractionRequest, signal?: AbortSignal): Promise<UserInteractionAnswer>;
}

export interface NewMemoryInput {
  scope: MemoryScope;
  kind: MemoryKind;
  content: string;
  /** extraction = 逐轮提炼；agent = remember 工具；onboarding = 冷启动种子 */
  origin: "extraction" | "plugin" | "agent" | "onboarding";
  sourceThreadKey: string;
}

/** 巩固批处理产出的变更（doc §4 第 3 步）；实现方翻译成 memory.* 事件。 */
export type MemoryChange =
  | { type: "supersede"; id: string; byId?: string }
  | { type: "forget"; id: string }
  | { type: "promote"; id: string; scope: MemoryScope }
  | { type: "decay"; id: string; importance: number };

/**
 * 记忆读写。实现方负责：初始置信度语义、检索排序
 * （importance/recency/pinned/FTS），以及翻译成 memory.* 事件。
 */
export interface MemoryPort {
  searchMemories(filter: MemoryQuery): Promise<MemoryRecord[]>;
  pageMemories(query: import("@read-aware/core").MemoryPageQuery): Promise<import("@read-aware/core").MemoryPage>;
  /** Active memories in `scopes` whose canonical text (`canonicalMemoryContent`) equals one of
   * `contents`, at most one per scope and text: an indexed lookup, never a listing of the scopes. */
  findMemoriesByContent(input: { scopes: MemoryScope[]; contents: string[] }): Promise<MemoryRecord[]>;
  /** Read revisions before model work; feedback must never be rebased onto a newer row.
   * With a filter: one ranked page of that query. Without: every active memory (consolidation's
   * input), read page by page in id order, so no store is too large to read. */
  snapshotMemories(filter?: MemoryQuery): Promise<import("@read-aware/core").MemorySnapshot[]>;
  /** Local atomic admission deduplicates normalized same-scope text. Automatic/plugin
   * candidates cannot recreate user-forgotten text; explicit remember may do so. */
  saveMemory(input: NewMemoryInput): Promise<MemoryRecord>;
  /** 提炼命中已有记忆 → 证据 +1（doc §4：反复出现才强化） */
  reinforceMemory(snapshot: import("@read-aware/core").MemorySnapshot, signal?: AbortSignal): Promise<void>;
  /** Returns the surviving read set at the commit boundary, never a later reread. */
  applyMemoryChanges(
    changes: MemoryChange[],
    snapshots: import("@read-aware/core").MemorySnapshot[],
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").MemorySnapshot[]>;
}

/**
 * 线程转录（对运行时只读）+ 滚动摘要。key 是 threadScopeKey()
 * （`book:<id>` | `global:<threadId>`）。
 *
 * 转录只有一个写入者：宿主的聊天界面。sendTurn 之前宿主先持久化本轮用户
 * 消息（其 id 作为 SendTurnInput.turnId 传入），流结束后再持久化助手回复
 * （失败则是 load 不返回的错误存根）。产品里这条路径是 useBookConversation →
 * conversation-store → ai_chat_commit（事件与展示列同一事务）；测试与 eval
 * 用 testing/transcript-host 扮演同一个宿主。运行时从不写转录。
 *
 * 因此一轮进行中（含轮后管道）load() 可能已含、也可能未含本轮消息：需要
 * "本轮之前的历史"的代码必须按 turnId 切分（history.ts 的 historyBeforeTurn），
 * 不得按条数推断。
 */
export interface ConversationPort {
  load(threadKey: string): Promise<TurnRecord[]>;
  /**
   * 历史对话原文检索（search_conversation 工具的后端；doc §6）。
   * threadKey 缺省时检索全部线程。一次接收多个查询变体（与
   * BookTextPort.searchText 同构——口语查询逐字命中率低，换词的成本
   * 不该是一个模型往返）；实现方必须走 text/search.ts 的
   * searchTurnRecords 做匹配（目标态被 FTS 替换）。
   */
  searchTurns(filter: {
    queries: string[];
    threadKey?: string;
    limit?: number;
    /** False excludes selection attachments from both matching and results. */
    includeAttachments?: boolean;
  }): Promise<Array<TurnRecord & { threadKey: string }>>;
  /** 线程的滚动摘要（conversation_insights bundle v0）；无则 undefined。 */
  getInsights(threadKey: string): Promise<string | undefined>;
  putInsights(threadKey: string, summary: string): Promise<void>;
  /** Remove the rolling summary when the owning conversation is cleared. */
  clearInsights(threadKey: string): Promise<void>;
  /**
   * Global threads with a user message but no title yet, most recent first
   * (`threadKey` narrows to one): what a title is written from.
   */
  untitledThreads(query: { limit: number; threadKey?: string }): Promise<UntitledThread[]>;
  /** Name a global thread (`aiConversation.titled`); `messageId` is the first user message it was written from. */
  titleThread(threadKey: string, title: string, messageId: string): Promise<void>;
}

/** A global thread awaiting its title, with the exchange to name it from. */
export interface UntitledThread {
  threadKey: string;
  /** The thread's first user message with text. */
  messageId: string;
  userText: string;
  /** The first reply, once saved. */
  assistantText?: string;
}

/** Event-backed profile summary; not a versioned context bundle. Absence is undefined. */
export interface ProfilePort {
  getProfileContext(): Promise<import("@read-aware/core").ProfileContext>;
  inspectProfileContext(
    query?: import("@read-aware/core").ProfileInspectionQuery,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").ProfileInspectionPage>;
  updateProfile(
    input: import("@read-aware/core").UserProfileChange,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").UserProfileReceipt>;
  completeOnboarding(
    input: import("@read-aware/core").OnboardingChange,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").OnboardingReceipt>;
  getProfileSummary(): Promise<string | undefined>;
  readProfile(
    query?: import("@read-aware/core").UserProfileQuery,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").UserProfilePage>;
  /** Internal onboarding write to the curated event-backed summary. */
  putProfileSummary(summary: string): Promise<void>;
}

/**
 * canonical ChapterRef（core read-models）+ agent 运行时的 hrefs 扩展。
 * hrefs：本章覆盖的 TOC 条目 href + 各 spine section id。运行时用来把
 * 阅读位置 / 选区的 chapter href 反查到章节索引（见 text/chapter-lookup）；
 * 不进 get_toc 的工具输出 —— 对模型是纯噪音。
 *
 * blocks / unit：本章的块数与块的含义（段落，或分页书的一页），来自章节 layout；
 * get_toc 据此告诉模型一章有多少段可读。
 */
export type ChapterRef = CoreChapterRef & {
  hrefs?: string[];
  blocks?: number;
  unit?: import("@read-aware/core").ChapterLayout["unit"];
};

export type BookTextHit = import("@read-aware/core").BookTextHit;

/**
 * 书籍正文访问（doc §11.5 抽取管道的读端）：导入时按章节抽取的纯文本。
 * 实现方决定检索方式（目标态 SQLite FTS；现状是 text/search.ts 的共享
 * 多查询扫描）；未抽取的书返回空。
 */
export interface BookTextPort {
  preparation?: {
    start(
      bookId: Id,
      options?: import("@read-aware/core").BookTextPrepareOptions,
    ): Promise<import("@read-aware/core").BookTextTaskSnapshot>;
    history(
      bookId: Id,
      query?: import("@read-aware/core").BookTextTaskHistoryQuery,
    ): Promise<import("@read-aware/core").BookTextTaskHistoryPage>;
    get(bookId: Id, taskId: string): Promise<import("@read-aware/core").BookTextTaskSnapshot>;
    list(bookId: Id): Promise<import("@read-aware/core").BookTextTaskSnapshot[]>;
    setPriority(
      bookId: Id,
      taskId: string,
      priority: import("@read-aware/core").BookTextPriority,
    ): Promise<import("@read-aware/core").BookTextTaskSnapshot>;
    pause(bookId: Id, taskId: string): Promise<import("@read-aware/core").BookTextTaskSnapshot>;
    resume(bookId: Id, taskId: string): Promise<import("@read-aware/core").BookTextTaskSnapshot>;
    cancel(bookId: Id, taskId: string): Promise<import("@read-aware/core").BookTextTaskSnapshot>;
  };
  getTextState?(bookId: Id): Promise<import("@read-aware/core").BookTextSnapshot>;
  getNavigationToc(bookId: Id, signal?: AbortSignal): Promise<import("@read-aware/core").BookNavigationToc>;
  listNavigationTargets(
    input: import("@read-aware/core").BookNavigationTargetsQuery,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").BookNavigationTargetsPage>;
  readRange(
    input: import("@read-aware/core").BookRangeQuery & { throughChapterIndex?: number },
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").BookRangePage>;
  listReferences(
    input: import("@read-aware/core").BookReferencesQuery & { throughChapterIndex?: number },
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").BookReferencesPage>;
  listImages(
    input: import("@read-aware/core").BookImagesQuery & { throughChapterIndex?: number },
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").BookImagesPage>;
  openImageResource(
    ownerKey: string,
    input: import("@read-aware/core").BookImageQuery & { throughChapterIndex?: number },
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").BookImageResource>;
  readImageInput?(
    ownerKey: string,
    input: import("@read-aware/core").BookImageQuery & { throughChapterIndex?: number },
    signal?: AbortSignal,
  ): Promise<
    | {
        status: "ready";
        image: import("@read-aware/core").BookImage;
        input: import("@read-aware/core").ModelImageInput;
      }
    | { status: "missing" | "external" | "unsupported"; image: import("@read-aware/core").BookImage }
  >;
  readReference(
    input: import("@read-aware/core").BookReferenceQuery & { throughChapterIndex?: number },
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").BookReferencePreview>;
  searchLocations(
    input: Omit<import("@read-aware/core").BookLocationSearch, "hrefs"> & { throughChapterIndex?: number },
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").BookLocationSearchPage>;
  getToc(bookId: Id): Promise<ChapterRef[]>;
  getChapterText(bookId: Id, chapterIndex: number): Promise<string | undefined>;
  /**
   * Reading coordinates of a chapter: block and sentence start offsets into its
   * text. A host without them still reads chapters, only without addresses.
   */
  getChapterLayout?(bookId: Id, chapterIndex: number): Promise<import("@read-aware/core").ChapterLayout | undefined>;
  /**
   * Where a reader CFI (a viewport or a selection) lies in the extracted text.
   * Null when the text is not ready or cannot place it. Returns positions, never text.
   */
  locate?(
    bookId: Id,
    target: { cfi: string; textQuote?: import("@read-aware/core").ReadingTextQuote },
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").BookTextLocation | null>;
  /** Host digest reads carry the prepared record identity, so an ABA source swap cannot relabel text. */
  getSourceVersion?(bookId: Id, signal?: AbortSignal): Promise<string>;
  getDigestChapter?(
    bookId: Id,
    chapterIndex: number,
    contentVersion: string,
    signal?: AbortSignal,
  ): Promise<{ text: string; title?: string; hrefs?: string[] } | undefined>;
  /** 一次接收多个查询变体，合并去重后的命中（减少模型的换词重试往返）。 */
  searchText(
    filter: import("@read-aware/core").BookTextSearch & { bookId: string },
    signal?: AbortSignal,
  ): Promise<BookTextHit[]>;
  /** Search the texts already on this device, of the whole shelf or of the books named, and say what that covered. */
  searchShelf(
    filter: import("@read-aware/core").ShelfTextSearch,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").ShelfTextSearchResult>;
}

/**
 * Host-owned catalog of non-sensitive preferences exposed to the agent. The
 * host registry validates every path, value, and target; credentials, endpoint
 * destinations, destructive actions, and plugin lifecycle controls never
 * enter the catalog.
 */
export interface SettingsPort {
  getModelCatalog(
    query: import("@read-aware/core").ModelCatalogQuery,
  ): Promise<import("@read-aware/core").ModelCatalogPage>;
  refreshModelCatalog(provider: string, signal?: AbortSignal): Promise<import("@read-aware/core").ModelCatalogPage>;
  resetReading(
    request: import("@read-aware/core").ReadingSettingsReset,
    signal?: AbortSignal,
  ): Promise<AgentSettingsUpdateResult>;
  getSettings(query?: AgentSettingsQuery): Promise<AgentSettingsSnapshot>;
  getSettingOptions(
    query: import("@read-aware/core").SettingsOptionsQuery,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").SettingsOptionsPage>;
  updateSettings(changes: AgentSettingChange[]): Promise<AgentSettingsUpdateResult>;
}

/**
 * 书籍记忆读写（book_memory 投影 v1：章节纪要 + 人物名录）。
 * 实现方以 book.chapterDigested 事件为写入口径——摘要是 LLM 产物、不可
 * 确定性重算，所以记录成事件而非只写投影；listDigests 读物化表。
 */
export interface BookMemoryPort {
  runExclusive<T>(bookId: Id, work: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  listDigests(bookId: Id): Promise<ChapterDigest[]>;
  inspectDigest(
    bookId: Id,
    chapterIndex: number,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").BookDigestSnapshot | null>;
  saveDigest(bookId: Id, digest: ChapterDigest, expectedRevision: string, signal?: AbortSignal): Promise<void>;
}

/** Host logging for degraded background work that cannot report through a UI. */
export interface AgentLogPort {
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
}

export interface AgentExtensionContextBlock {
  /** Host-stamped provenance; plugin output cannot impersonate another source. */
  source: string;
  title?: string;
  content: string;
}

export interface AgentExtensionContextRequest {
  scope: ThreadScope;
  userText: string;
  /** Host-only turn lifetime; never forwarded as plugin-authored authority. */
  signal?: AbortSignal;
}

export interface ExternalMemoryCandidate {
  scope: MemoryScope;
  kind: MemoryKind;
  content: string;
  /** Host-only registration guard and callback; never persisted as memory fields. */
  available?: () => boolean;
  report?: (outcome: import("@read-aware/core").MemoryCandidateOutcome) => void;
}

export interface ExternalMemoryCandidateRequest {
  scope: ThreadScope;
  userText: string;
  assistantText: string;
  signal?: AbortSignal;
}

export interface RuntimeDeps {
  /** Optional BYOK public web retrieval; credentials stay in the host. */
  web?: import("./web/types").WebPort;
  images?: { read(image: TurnImage, signal?: AbortSignal): Promise<import("@read-aware/core").ModelImageInput> };
  readingAiActions: import("@read-aware/core").ReadingAiPort;
  schedules: {
    list(
      query?: import("@read-aware/core").PluginScheduleQuery,
    ): Promise<import("@read-aware/core").PluginSchedulePage>;
    control(
      input: import("@read-aware/core").PluginScheduleControl,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").PluginScheduleReceipt>;
  };
  sync: import("@read-aware/core").HostSyncPort;
  maintenance: import("@read-aware/core").HostMaintenancePort;
  diagnostics: import("@read-aware/core").HostDiagnosticsPort;
  resources(threadKey: string, bookId?: string): import("@read-aware/core").ResourcePort;
  /** Versioned context bundles (MEM13). Scope and spoiler authority are host-resolved per call. */
  contextBundles: import("@read-aware/core").ContextBundlePort;
  downloadResource(
    threadKey: string,
    input: import("@read-aware/core").ResourceDownloadInput,
    signal?: AbortSignal,
  ): Promise<import("@read-aware/core").ResourceDownloadReceipt>;
  bookGraphTasks: import("@read-aware/core").BookGraphTaskPort;
  bookClassification: {
    inspect(
      bookId: string,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").BookClassificationSnapshot | null>;
    change(
      input: import("@read-aware/core").BookClassificationChange,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").BookClassificationReceipt>;
    /** The reader's own on/off for a book's spoiler protection; their latest word wins. */
    setSpoilerProtection(
      bookId: string,
      enabled: boolean,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").BookClassificationReceipt>;
  };
  memoryManagement: {
    inspect(id: string, signal?: AbortSignal): Promise<import("@read-aware/core").MemorySnapshot | null>;
    mutate(
      input: import("@read-aware/core").MemoryMutation,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").MemoryMutationReceipt>;
  };
  entityRegistry: {
    query(
      input?: import("@read-aware/core").EntityQuery,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").EntityPage>;
    decide(
      input: import("@read-aware/core").EntityDecision,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").EntityDecisionReceipt>;
  };
  identityConsolidation: import("@read-aware/core").IdentityConsolidationPort;
  hostCommands: {
    list(signal?: AbortSignal): Promise<import("@read-aware/core").HostCommandSnapshot>;
    execute(
      request: import("@read-aware/core").HostCommandRequest,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").HostCommandReceipt>;
  };
  readingContextPolicy?: import("./runtime/reading-context-policy").ReadingContextPolicy;
  environment: { snapshot(): Promise<import("@read-aware/core").HostEnvironmentSnapshot> };
  operationAvailability?: import("@read-aware/core").OperationAvailabilityPort;
  changes?: (scope: import("./thread-scope").ThreadScope) => import("@read-aware/core").ChangesPort;
  jobs?: (scope: import("./thread-scope").ThreadScope) => import("@read-aware/core").DurableJobsPort & {
    inspectPlan(id: string): Promise<import("@read-aware/core").DurableJobPlan>;
  };
  transactions?: (scope: import("./thread-scope").ThreadScope) => import("@read-aware/core").TransactionsPort & {
    inspectPreview(id: string): Promise<import("@read-aware/core").AtomicPreview | null>;
  };
  pluginServices?: {
    list(
      scope: import("./thread-scope").ThreadScope,
      query?: import("@read-aware/core").PluginServiceQuery,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").PluginServicePage>;
    call(
      scope: import("./thread-scope").ThreadScope,
      request: import("@read-aware/core").PluginServiceCall,
      authorize: (subject: string, signal: AbortSignal) => Promise<boolean>,
      signal?: AbortSignal,
    ): Promise<
      | { executed: false; reason: "declined" }
      | { executed: true; receipt: import("@read-aware/core").PluginServiceReceipt }
    >;
  };
  window: import("@read-aware/core").HostWindowPort;
  conversationControl: {
    turnRequests(): Promise<import("@read-aware/core").ConversationTurnRequestSnapshot[]>;
    requestTurn(
      request: import("@read-aware/core").ConversationTurnRequest,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").ConversationTurnRequestSnapshot>;
    cancelTurnRequest(
      id: string,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").ConversationTurnRequestSnapshot>;
    snapshot(): Promise<import("@read-aware/core").ConversationRuntimeSnapshot>;
    listThreads(): Promise<import("@read-aware/core").ThreadSummary[]>;
    createThread(
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").ConversationControlReceipt & { draft: true }>;
    selectThread(id: string, signal?: AbortSignal): Promise<import("@read-aware/core").ConversationControlReceipt>;
    stop(
      target: import("@read-aware/core").ConversationTarget,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").ConversationControlReceipt>;
    clear(
      target: import("@read-aware/core").ConversationTarget,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").ConversationControlReceipt>;
  };
  hostIO: {
    listPluginContributions(
      query?: import("@read-aware/core").PluginContributionQuery,
    ): Promise<import("@read-aware/core").PluginContributionPage>;
    listPlugins(
      query?: import("@read-aware/core").PluginDirectoryQuery,
    ): Promise<import("@read-aware/core").PluginDirectoryPage>;
    writeClipboard(text: string, signal?: AbortSignal): Promise<void>;
    exportFile(file: import("@read-aware/core").HostExportFile, signal?: AbortSignal): Promise<boolean>;
    openExternal(url: string, signal?: AbortSignal): Promise<void>;
  };
  workspace: {
    snapshot(query?: import("@read-aware/core").WorkspaceQuery): Promise<import("@read-aware/core").WorkspaceSnapshot>;
    navigate(
      target: import("@read-aware/core").WorkspaceTarget,
      expectedRevision?: number,
      signal?: AbortSignal,
    ): Promise<import("@read-aware/core").WorkspaceReceipt>;
  };
  /** Live host preference; disabled blocks derived-memory work, not stored-data reads. */
  memoryPolicy?: import("./memory/build-policy").MemoryBuildPolicy;
  library: LibraryPort;
  annotations: AnnotationsPort;
  bookmarks: BookmarksPort;
  reader: ReaderPort;
  interactions: UserInteractionPort;
  conversations: ConversationPort;
  profile: ProfilePort;
  memory: MemoryPort;
  bookText: BookTextPort;
  bookMemory: BookMemoryPort;
  settings: SettingsPort;
  log?: AgentLogPort;
  /**
   * 宿主注入的额外工具（产品侧：用户插件注册的 agent 工具）。每次模型请求
   * 前重新取快照，无需 invalidateAgents。已发出的请求使用原工具定义；
   * execute 必须复核注册身份、生命周期及当前可用性，不能转交同名新实现。
   */
  extraTools?: (scope: ThreadScope) => AgentTool[];
  /** Bounded, provenance-stamped data blocks appended to the current user turn. */
  extraContext?: (request: AgentExtensionContextRequest) => Promise<AgentExtensionContextBlock[]>;
  /** Candidates only: AgentThread validates and writes them through MemoryPort. */
  extraMemoryCandidates?: (request: ExternalMemoryCandidateRequest) => Promise<ExternalMemoryCandidate[]>;
}
