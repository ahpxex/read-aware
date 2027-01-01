import { operationCall } from "../testing/tool-operation";
/**
 * 工具表面契约：每个内置工具塞给模型的文本必须"可读"——不允许裸毫秒字段、
 * 不允许 epoch 毫秒数字、体积有上界。新工具必须在 SURFACE_CASES 里登记一组
 * 可执行的参数，否则完备性检查会失败——这是有意的强制。
 */
import { describe, expect, test } from "bun:test";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { Id } from "@read-aware/core";
import { createInMemoryDeps, type InMemorySeed } from "../testing/fixtures";
import type { ThreadScope } from "../thread-scope";
import { buildAgentTools } from "./registry";
import type { RuntimeDeps } from "../ports";

function enableFixtureWeb(deps: RuntimeDeps) {
  deps.web = {
    configured: () => true,
    search: async (input) => ({
      provider: "fixture",
      query: input.query,
      sources: [{ title: "Example", url: "https://example.com/", snippet: "Example Domain" }],
      retrievedAt: "2026-09-19T00:00:00Z",
    }),
    fetch: async (input) => ({
      provider: "fixture",
      url: input.url,
      finalUrl: input.url,
      title: "Example",
      text: "Example Domain",
      offset: 0,
      nextOffset: null,
      retrievedAt: "2026-09-19T00:00:00Z",
    }),
  };
}

const BOOK_ID = "book-1" as Id;

function seed(): InMemorySeed {
  return {
    books: [
      {
        id: BOOK_ID,
        title: "The Locked Room",
        author: "Mira Vale",
        progressPercent: 18,
        status: "reading",
      },
    ],
    collections: [{ id: "col-1" as Id, name: "Mysteries", createdAt: "2026-06-01T00:00:00Z" }],
    bookStats: [
      {
        bookId: BOOK_ID,
        progressPercent: 18,
        status: "reading",
        totalMs: 5_427_000,
        firstReadAt: "2026-07-01T08:00:00Z",
        lastReadAt: "2026-08-09T21:30:00Z",
        daily: { "2026-08-09": 2_520_000, "2026-07-01": 2_907_000 },
      },
    ],
    bookmarks: [
      {
        id: "bm-1",
        bookId: BOOK_ID,
        name: "The study door",
        kind: "location",
        target: { contentVersion: "v1", fraction: 0.4 },
        createdAt: "2026-08-02T00:00:00Z",
        updatedAt: "2026-08-02T00:00:00Z",
      },
    ],
    annotations: [
      {
        kind: "note",
        id: "note-1" as Id,
        bookId: BOOK_ID,
        body: "The clock stopped at nine.",
        createdAt: "2026-08-01T00:00:00Z",
        updatedAt: "2026-08-01T00:00:00Z",
      },
      {
        kind: "highlight",
        id: "hl-1" as Id,
        bookId: BOOK_ID,
        text: "wet footprints",
        color: "yellow",
        style: "highlight",
        createdAt: "2026-08-01T00:00:00Z",
        updatedAt: "2026-08-01T00:00:00Z",
      },
    ],
    chapters: {
      [BOOK_ID]: [{ title: "Wet Footprints", text: "Victor is found dead in a locked study." }],
    },
  };
}

/**
 * 每个工具一组可成功执行的参数。凡是新增工具，必须在这里补一条 ——
 * 完备性断言会指认漏网的名字。
 */
const SURFACE_CASES: Record<string, Record<string, unknown>> = {
  present_web_images: { images: [{ id: "unavailable-image", caption: "Source image" }] },
  web_search: { query: "example" },
  web_fetch: { url: "https://example.com/" },
  get_conversation_state: {},
  get_sync_status: {},
  get_software_update: {},
  sync_now: {},
  import_book: {},
  read_file: {},
  export_data: {},
  check_book_files: {},
  list_duplicate_books: {},
  merge_duplicate_books: { bookId: BOOK_ID },
  list_plugin_schedules: {},
  manage_plugin_schedule: { action: "pause", pluginId: "fixture", id: "refresh" },
  manage_conversation: { action: "create" },
  list_installed_plugins: {},
  copy_to_clipboard: { text: "Requested text" },
  export_text_file: { filename: "reading.txt", content: "Requested text" },
  read_book_image: { image: { bookId: BOOK_ID, contentVersion: "v1", sectionIndex: 0, index: 0 } },
  get_host_capabilities: {},
  list_book_images: { bookId: BOOK_ID, contentVersion: "v1", sectionIndex: 0 },
  present_book_image: {
    image: { bookId: BOOK_ID, contentVersion: "v1", sectionIndex: 0, index: 0 },
    caption: "The house",
  },
  get_workspace: {},
  navigate_app: { target: { surface: "stats" } },
  list_books: {},
  get_book_overview: { bookId: BOOK_ID },
  get_annotations: { bookId: BOOK_ID },
  list_bookmarks: {},
  save_bookmark: { kind: "location", name: "Here" },
  manage_bookmark: { action: "rename", bookmarkId: "bm-1", name: "The locked study" },
  list_collections: {},
  get_reading_stats: {},
  get_reading_time: {},
  get_reading_insights: {},
  update_book: { bookId: BOOK_ID, starred: true, rating: 4.5 },
  edit_book_metadata: {
    bookId: BOOK_ID,
    fields: { series: "Dune Chronicles", seriesIndex: 1, isbn: "978-0-441-17271-9" },
  },
  tag_books: { add: ["Science fiction"] },
  manage_tags: { action: "list" },
  look_up_book_metadata: {},
  manage_collection: { action: "create", name: "New shelf" },
  delete_books: { bookIds: [BOOK_ID] },
  export_book_files: { bookIds: [BOOK_ID] },
  delete_collection: { collectionId: "col-1" },
  create_annotation: { kind: "note", bookId: BOOK_ID, body: "A stray thought." },
  apply_annotation_changes: { changes: [{ op: "updateNote", annotationId: "note-1", body: "Batch revised thought." }] },
  search_memory: {},
  get_user_profile: {},
  update_user_profile: { summary: "Prefers concise explanations." },
  manage_memory: { action: "inspect", memoryId: "surface-memory" },
  classify_book: { action: "inspect", bookId: BOOK_ID },
  set_spoiler_protection: { enabled: true },
  manage_book_graph: { action: "list", bookId: BOOK_ID },
  remember: { content: "The reader enjoys locked-room mysteries.", scope: "user", kind: "preference" },
  search_conversation: { queries: ["clue"] },
  get_recent_turns: {},
  get_conversation_insights: { bookId: BOOK_ID },
  get_toc: { bookId: BOOK_ID },
  get_book_text_status: { bookId: BOOK_ID },
  prepare_book_text: { bookId: BOOK_ID },
  get_navigation_toc: { bookId: BOOK_ID },
  list_book_navigation_targets: { bookId: BOOK_ID, contentVersion: "v1", kind: "pages" },
  find_book_locations: { bookId: BOOK_ID, query: "Victor" },
  list_book_references: { bookId: BOOK_ID, contentVersion: "fixture", sectionIndex: 0 },
  read_book_reference: { reference: { bookId: BOOK_ID, contentVersion: "fixture", sectionIndex: 0, index: 0 } },
  read_chapter: { bookId: BOOK_ID, chapterIndex: 0 },
  search_book_text: { queries: ["footprints"], bookId: BOOK_ID },
  query_book_graph: { bookId: BOOK_ID },
  present_books: { bookIds: [BOOK_ID] },
  draw_figure: {
    kind: "timeline",
    title: "The night",
    bookId: BOOK_ID,
    items: ["Dinner", "The door", "The clock"].map((text, hour) => ({ when: `${hour + 7} pm`, text })),
  },
  open_book: { bookId: BOOK_ID },
  get_reading_session: {},
  navigate_reading: { action: "next" },
  control_read_aloud: { action: "stop" },
  configure_reading_mode: { active: false },
  ask_user_form: { title: "Reading plan", fields: [{ id: "pace", kind: "text", label: "Pages per day" }] },
  onboard_reader: {
    title: "Reading profile",
    labels: { goals: "Goals", background: "Background", explanationDepth: "Depth", language: "Language" },
  },
  ask_user: {
    question: "Which direction?",
    options: [
      { id: "summarize", label: "Summarize" },
      { id: "compare", label: "Compare" },
    ],
  },
  get_settings: {},
  get_setting_options: { path: "reading.fontFamily" },
  update_settings: { changes: [{ path: "appearance.theme", value: "dark" }] },
  reset_reading_settings: { action: "inherit", target: { kind: "book", bookId: BOOK_ID } },
};

/** 模型可见文本的表面规则。 */
function expectLegibleSurface(toolName: string, text: string): void {
  // 裸毫秒字段（totalMs / wallTimeMs / …）不得进入上下文
  expect(text, `${toolName} leaks a raw *Ms field`).not.toMatch(/"\w*Ms"\s*:/);
  // epoch 毫秒（13 位数字）同理——时间一律 ISO 或已格式化时长
  expect(text, `${toolName} leaks an epoch-ms number`).not.toMatch(/\b1[6-9]\d{11}\b/);
  // 单次工具结果的体积上界（read_chapter 分片 12k + JSON 包装的余量）
  expect(text.length, `${toolName} result exceeds the surface budget`).toBeLessThanOrEqual(16_000);
}

function resultText(result: AgentToolResult<unknown>): string {
  const content = result.content[0];
  if (!content || content.type !== "text") throw new Error("expected a text tool result");
  return content.text;
}

function bindFixtureContentVersion(value: unknown, contentVersion: string): void {
  if (Array.isArray(value)) {
    for (const item of value) bindFixtureContentVersion(item, contentVersion);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (key === "contentVersion") (value as Record<string, unknown>)[key] = contentVersion;
    else bindFixtureContentVersion(child, contentVersion);
  }
}

function toolNames(scope: ThreadScope): string[] {
  const { deps } = createInMemoryDeps(seed());
  enableFixtureWeb(deps);
  return buildAgentTools(scope, deps).map((tool) => tool.name);
}

describe("tool surface contract", () => {
  const globalScope: ThreadScope = { kind: "global", threadId: "surface-thread" };
  const bookScope: ThreadScope = { kind: "book", bookId: BOOK_ID };

  test("every registered tool has a surface case", () => {
    const registered = new Set([...toolNames(globalScope), ...toolNames(bookScope)]);
    const missing = [...registered].filter(
      (name) => !Object.keys(SURFACE_CASES).some((operation) => operationCall(operation).name === name),
    );
    const stale = Object.keys(SURFACE_CASES).filter((name) => !registered.has(operationCall(name).name));
    expect(missing).toEqual([]);
    expect(stale).toEqual([]);
  });

  for (const scope of [globalScope, bookScope]) {
    test(`${scope.kind} scope tools emit legible, bounded text`, async () => {
      const names = toolNames(scope);
      for (const name of Object.keys(SURFACE_CASES).filter((operation) =>
        names.includes(operationCall(operation).name),
      )) {
        if (
          scope.kind === "book" &&
          // Only the global form of this family reads a stored summary.
          name === "get_conversation_insights"
        )
          continue;
        const params = structuredClone(SURFACE_CASES[name]);
        if (!params) continue; // 完备性由上面的用例把守
        // 每个工具独立的 fixture：破坏性工具（fixture 自动批准权限）不得污染后续用例
        const { deps } = createInMemoryDeps(seed());
        enableFixtureWeb(deps);
        const contentVersion = (await deps.reader.getSession()).location?.contentVersion;
        if (!contentVersion) throw new Error("expected the fixture reader to expose a content version");
        bindFixtureContentVersion(params, contentVersion);
        deps.bookText.listReferences = async (input) => ({
          bookId: input.bookId,
          contentVersion: input.contentVersion,
          sectionIndex: input.sectionIndex,
          status: "available",
          items: [],
          total: 0,
          nextOffset: null,
        });
        deps.bookText.readReference = async (input) => ({
          reference: input.reference,
          status: "resolved",
          label: "Note",
          text: "Reference preview",
          offset: 0,
          totalLength: 17,
          nextOffset: null,
        });
        deps.hostIO.writeClipboard = async () => {};
        deps.bookText.listNavigationTargets = async (input) => ({
          ...input,
          status: "absent",
          items: [],
          total: 0,
          nextOffset: null,
        });
        deps.bookText.listImages = async (input) => ({
          bookId: input.bookId,
          contentVersion: input.contentVersion,
          sectionIndex: input.sectionIndex,
          status: "available",
          // One picture, for a call that names it; a listing of the section stays empty.
          items:
            input.limit === 1
              ? [
                  {
                    image: {
                      bookId: input.bookId,
                      contentVersion: input.contentVersion,
                      sectionIndex: input.sectionIndex,
                      index: 0,
                    },
                    alt: "",
                  },
                ]
              : [],
          total: 0,
          nextOffset: null,
        });
        deps.library.previewMerge = async () => ({
          revision: `bmg1:${"a".repeat(64)}`,
          keep: { id: BOOK_ID, title: "Keeper", author: "Author", createdAt: "2026-09-01" },
          merged: [{ id: "duplicate", title: "Duplicate", author: "Author", createdAt: "2026-09-02" }],
        });
        deps.library.mergeDuplicates = async () => ({
          committed: true,
          keepId: BOOK_ID,
          redirects: [{ from: "duplicate", to: BOOK_ID }],
        });
        deps.bookText.readImageInput = async (_owner, input) => ({
          status: "missing",
          image: { image: input.image, alt: "Missing illustration" },
        });
        deps.settings.resetReading = async () => ({
          changed: [],
          settings: await deps.settings.getSettings({ section: "reading" }),
        });
        const importTask: import("@read-aware/core").BookImportTaskSnapshot = {
          taskId: "import-task",
          sourceName: "book.epub",
          phase: "completed",
          revision: 3,
          createdAt: "2026-09-12",
          updatedAt: "2026-09-12",
          cancellable: false,
          cancelRequested: false,
          errorCode: null,
          receipt: {
            status: "duplicate",
            book: {
              id: BOOK_ID,
              title: "The Locked Room",
              format: "epub",
              starred: false,
              collectionId: null,
              addedAt: "2026-09-01T00:00:00Z",
              updatedAt: "2026-09-01T00:00:00Z",
            },
          },
        };
        const file: import("@read-aware/core").ResourceRef = {
          id: "file",
          name: "notes.txt",
          mimeType: "text/plain",
          size: 4,
          state: "ready",
          source: "picked",
          expiresAt: Date.parse("2026-09-10T12:00:00Z"),
        };
        deps.resources = () => ({
          pick: async () => ({ cancelled: false, resources: [file] }),
          stat: async () => file,
          read: async () => ({ data: new Uint8Array([116, 101, 115, 116]).buffer, nextOffset: 4, eof: true }),
          release: async () => {},
        });
        deps.exportData = async () => ({
          cancelled: false,
          fileName: "ReadAware.zip",
          size: 2_048,
          counts: { books: 1, annotations: 2 },
          missingBookFiles: 0,
        });
        deps.sync.requestSync = async () => ({ status: "completed", snapshot: await deps.sync.snapshot() });
        deps.library.startImportResource = async () => importTask;
        deps.library.getImportTask = async () => importTask;
        if (name === "manage_plugin_schedule") {
          const schedule = {
            pluginId: "fixture",
            id: "refresh",
            label: "Refresh",
            everyMinutes: 60,
            paused: false,
            running: false,
            lastStartedAt: null,
            lastFinishedAt: null,
            lastSuccessAt: null,
            lastOutcome: null,
            lastErrorCode: null,
          };
          deps.schedules.list = async () => ({ schedules: [schedule], total: 1, nextOffset: null });
          deps.schedules.control = async () => ({ status: "completed", schedule: { ...schedule, paused: true } });
        }
        if (name === "manage_memory")
          params.memoryId = (
            await deps.memory.saveMemory({
              content: "The reader enjoys mysteries.",
              scope: "user",
              kind: "preference",
              origin: "agent",
              sourceThreadKey: "surface",
            })
          ).id;
        if (name === "apply_annotation_changes") {
          for (const change of params.changes as Record<string, unknown>[])
            change.expectedRevision = (await deps.annotations.inspectAnnotation(String(change.annotationId)))!.revision;
        }
        // The global thread names its books; a book thread tags its own.
        if (name === "tag_books" && scope.kind === "global") params.bookIds = [BOOK_ID];
        if (name === "update_user_profile") params.expectedRevision = (await deps.profile.readProfile()).revision;
        const tool = buildAgentTools(scope, deps).find(
          (candidate: AgentTool) => candidate.name === operationCall(name).name,
        );
        if (!tool) throw new Error(`${name} was not registered`);
        const result = await tool.execute(`surface-${name}`, operationCall(name, params).arguments);
        expectLegibleSurface(name, resultText(result));
      }
    });
  }

  test("get_reading_stats presents durations, not milliseconds", async () => {
    const { deps } = createInMemoryDeps(seed());
    const tool = buildAgentTools(globalScope, deps).find((candidate) => candidate.name === "query_reading_stats");
    if (!tool) throw new Error("get_reading_stats was not registered");
    const text = resultText(await tool.execute("surface-stats", { request: { operation: "overview" } }));
    expect(text).toContain("1h 30m");
    expect(text).not.toContain("5427000");
  });
});
