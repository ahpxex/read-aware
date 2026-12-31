import { operationCall } from "../testing/tool-operation";
/**
 * 工具表面契约：每个内置工具塞给模型的文本必须"可读"——不允许裸毫秒字段、
 * 不允许 epoch 毫秒数字、体积有上界。新工具必须在 SURFACE_CASES 里登记一组
 * 可执行的参数，否则完备性检查会失败——这是有意的强制。
 */
import { describe, expect, test } from "bun:test";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { HOST_COMMAND_IDS, type Id } from "@read-aware/core";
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
  explain_selection: {},
  define_term: {},
  translate_selection: {},
  summarize_chapter: {},
  get_conversation_state: {},
  get_sync_status: {},
  get_software_update: {},
  verify_local_data: {},
  request_projection_repair: {},
  request_diagnostics_report: { action: "export" },
  request_backup: { action: "export" },
  request_ai_connection_test: {},
  pick_resource_files: {},
  download_resource: { url: "https://example.com/book.txt", name: "book.txt" },
  import_resource_book: { id: "resource-fixture" },
  get_book_import_tasks: { taskId: "import-task" },
  cancel_book_import_task: { taskId: "import-task" },
  open_book_resource: { bookId: BOOK_ID },
  open_book_cover: { bookId: BOOK_ID },
  list_book_formats: {},
  inspect_resource_book: { id: "resource" },
  get_book_enrichment: { bookId: BOOK_ID },
  get_book_content_state: { bookId: BOOK_ID },
  check_book_files: {},
  retry_book_enrichment: { bookId: BOOK_ID },
  list_duplicate_books: {},
  preview_book_merge: { bookId: BOOK_ID },
  merge_duplicate_books: { bookId: BOOK_ID, expectedRevision: `bmg1:${"a".repeat(64)}` },
  resolve_book_reference: { bookId: BOOK_ID },
  copy_resource_image: { id: "resource-fixture" },
  read_resource_text: { id: "resource-fixture" },
  save_resource: { id: "resource-fixture" },
  release_resource: { id: "resource-fixture" },
  open_maintenance_settings: { surface: "diagnostics" },
  manage_sync: { action: "settings" },
  list_plugin_schedules: {},
  manage_plugin_schedule: { action: "pause", pluginId: "fixture", id: "refresh" },
  manage_conversation: { action: "create" },
  request_conversation_turn: { action: "draft", target: { kind: "book", id: BOOK_ID }, text: "A question for review" },
  list_installed_plugins: {},
  list_plugin_contributions: {},
  copy_to_clipboard: { text: "Requested text" },
  export_text_file: { filename: "reading.txt", content: "Requested text" },
  read_book_image: { image: { bookId: BOOK_ID, contentVersion: "v1", sectionIndex: 0, index: 0 } },
  open_resource_external: { id: "surface-file" },
  pick_resource_directory: {},
  list_resource_directory: { id: "surface-directory" },
  open_directory_resource: { id: "surface-directory", relativePath: "book.txt" },
  release_resource_directory: { id: "surface-directory" },
  open_external_url: { url: "https://readaware.app/" },
  get_host_environment: {},
  get_operation_availability: { operation: "llm.infer" },
  get_host_capabilities: {},
  get_app_window: {},
  get_reader_image: {},
  list_book_images: { bookId: BOOK_ID, contentVersion: "v1", sectionIndex: 0 },
  present_book_image: {
    image: { bookId: BOOK_ID, contentVersion: "v1", sectionIndex: 0, index: 0 },
    caption: "The house",
  },
  show_book_image: { image: { bookId: BOOK_ID, contentVersion: "v1", sectionIndex: 0, index: 0 } },
  open_book_image_resource: { image: { bookId: BOOK_ID, contentVersion: "v1", sectionIndex: 0, index: 0 } },
  control_reader_image: { request: { id: "image", action: "zoom-in" } },
  control_app_window: { request: { action: "maximize" } },
  get_workspace: {},
  navigate_app: { target: { surface: "stats" } },
  list_host_commands: {},
  execute_host_command: { id: "go-stats" },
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
  delete_book: { bookId: BOOK_ID },
  delete_books: { bookIds: [BOOK_ID] },
  export_book_files: { bookIds: [BOOK_ID] },
  list_book_removal_cleanup: {},
  delete_collection: { collectionId: "col-1" },
  create_annotation: { kind: "note", bookId: BOOK_ID, body: "A stray thought." },
  edit_annotation: { annotationId: "note-1", body: "Revised thought." },
  apply_annotation_changes: { changes: [{ op: "updateNote", annotationId: "note-1", body: "Batch revised thought." }] },
  delete_annotation: { annotationId: "hl-1" },
  search_memory: {},
  get_user_profile: {},
  inspect_user_profile: {},
  query_entities: { kind: "identities" },
  manage_entity: { op: "resolve", entityId: "surface-entity", kind: "person", canonicalName: "Alice" },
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
  get_book_text_task_history: { bookId: BOOK_ID },
  get_book_text_tasks: { bookId: BOOK_ID },
  set_book_text_task_priority: { bookId: BOOK_ID, taskId: "prepared-in-test", priority: "background" },
  pause_book_text_task: { bookId: BOOK_ID, taskId: "prepared-in-test" },
  resume_book_text_task: { bookId: BOOK_ID, taskId: "prepared-in-test" },
  cancel_book_text_task: { bookId: BOOK_ID, taskId: "prepared-in-test" },
  get_navigation_toc: { bookId: BOOK_ID },
  list_book_navigation_targets: { bookId: BOOK_ID, contentVersion: "v1", kind: "pages" },
  find_book_locations: { bookId: BOOK_ID, query: "Victor" },
  read_book_range: {},
  list_book_references: { bookId: BOOK_ID, contentVersion: "fixture", sectionIndex: 0 },
  read_book_reference: { reference: { bookId: BOOK_ID, contentVersion: "fixture", sectionIndex: 0, index: 0 } },
  show_book_reference: { reference: { bookId: BOOK_ID, contentVersion: "fixture", sectionIndex: 0, index: 0 } },
  close_book_reference: { id: "preview" },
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
  set_reader_controls: { visible: true },
  manage_reading_emphasis: { action: "list" },
  set_reading_selection: {
    action: "select",
    range: { bookId: BOOK_ID, contentVersion: "fixture", cfi: "epubcfi(/6/2!/4/2,/1:0,/1:6)" },
  },
  get_reader_panels: {},
  set_reader_panel: { panel: "toc", open: true },
  set_reader_panel_width: { panel: "toc", width: 320 },
  focus_reader: { target: "content" },
  ask_user_form: { title: "Reading plan", fields: [{ id: "pace", kind: "text", label: "Pages per day" }] },
  onboard_reader: {
    title: "Reading profile",
    labels: { goals: "Goals", background: "Background", explanationDepth: "Depth", language: "Language" },
  },
  capture_context_bundle: { kind: "user_profile_context" },
  list_context_bundles: { kind: "user_profile_context" },
  read_context_bundle: { kind: "user_profile_context", version: `cb1:${"0".repeat(64)}` },
  export_context_bundle: { kind: "conversation_insights_context", version: `cb1:${"0".repeat(64)}` },
  ask_user: {
    question: "Which direction?",
    options: [
      { id: "summarize", label: "Summarize" },
      { id: "compare", label: "Compare" },
    ],
  },
  get_settings: {},
  get_setting_options: { path: "reading.fontFamily" },
  get_model_catalog: { provider: "openai" },
  refresh_model_catalog: { provider: "openai" },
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
          [
            "explain_selection",
            "define_term",
            "translate_selection",
            "summarize_chapter",
            "get_conversation_insights",
            "download_resource",
          ].includes(name)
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
        deps.reader.previewReference = async (_owner, input) => ({
          status: "opened",
          id: "preview",
          sessionId: "fixture",
          preview: await deps.bookText.readReference(input),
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
        deps.bookText.openImageResource = async (_owner, input) => ({
          status: "missing",
          image: { image: input.image, alt: "" },
        });
        deps.reader.openImage = async () => ({ status: "not-opened", reason: "missing" });
        deps.reader.getImage = async () => ({
          id: "image",
          sessionId: "fixture",
          bookId: BOOK_ID,
          revision: 1,
          scale: 1,
          rotation: 0,
          panX: 0,
          panY: 0,
        });
        deps.reader.controlImage = async () => ({
          status: "updated",
          snapshot: {
            id: "image",
            sessionId: "fixture",
            bookId: BOOK_ID,
            revision: 2,
            scale: 1.5,
            rotation: 0,
            panX: 0,
            panY: 0,
          },
        });
        deps.window.control = async () => ({
          status: "requested",
          snapshot: {
            supported: true,
            revision: 1,
            minimized: false,
            maximized: true,
            fullscreen: false,
            focused: true,
          },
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
        deps.library.getEnrichment = async (bookId) => ({
          bookId,
          cover: { status: "none", local: false },
          metadataPending: false,
          sourceLocal: true,
          supported: true,
          job: { phase: "idle", startedAt: null, finishedAt: null, errorCode: null, reason: null },
        });
        deps.library.retryEnrichment = async (bookId) => ({
          status: "not-needed",
          snapshot: await deps.library.getEnrichment(bookId),
        });
        const resources = deps.resources("surface");
        deps.downloadResource = async () => ({
          status: "downloaded",
          resource: {
            id: "downloaded",
            name: "book.txt",
            mimeType: "text/plain",
            size: 10,
            state: "ready",
            source: "created",
            expiresAt: Date.parse("2026-09-10T12:00:00Z"),
          },
        });
        deps.bookText.readImageInput = async (_owner, input) => ({
          status: "missing",
          image: { image: input.image, alt: "Missing illustration" },
        });
        deps.resources = () => ({
          ...resources,
          pickDirectory: async () => ({
            cancelled: false,
            directory: { id: "surface-directory", name: "Reading", expiresAt: Date.parse("2026-09-13T12:00:00Z") },
          }),
          listDirectory: async () => ({
            entries: [{ name: "book.txt", relativePath: "book.txt", kind: "file", size: 10, modifiedAt: null }],
            nextCursor: null,
            omittedCount: 0,
          }),
          openDirectoryFile: async () => ({
            id: "surface-file",
            name: "book.txt",
            mimeType: "text/plain",
            size: 10,
            source: "picked",
            state: "ready",
            expiresAt: Date.parse("2026-09-13T12:00:00Z"),
          }),
          releaseDirectory: async () => {},
          openAssociated: async () => ({ opened: true }),
          copyImage: async () => ({ copied: true, width: 2, height: 3 }),
        });
        deps.library.inspectResource = async () => ({
          status: "parsed",
          coverage: "initialization",
          formatHint: "epub",
          sectionCount: 3,
          errorCode: null,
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
        deps.library.startImportResource = async () => importTask;
        deps.library.getImportTask = async () => importTask;
        deps.library.listImportTasks = async () => [importTask];
        deps.library.cancelImportTask = async () => importTask;
        deps.hostIO.openExternal = async () => {};
        deps.diagnostics.requestProjectionRepair = async () => ({ action: "repair", status: "cancelled" });
        deps.diagnostics.requestReport = async (action) => ({ action, status: "cancelled" });
        deps.diagnostics.verifyProjections = async () => ({
          scope: "event-projections",
          checkedAt: "2026-09-11T00:00:00Z",
          consistent: false,
          eventsReplayed: 20,
          driftedTables: 1,
          onlyLiveRows: 2,
          onlyReplayedRows: 0,
        });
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
        if (name === "read_book_range")
          params.range = (await deps.bookText.searchLocations({ bookId: BOOK_ID, query: "Victor" })).hits[0].range;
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
        // The generic fixture has no attached host command runtime. These receipts
        // exercise output formatting only; shared-service tests prove execution.
        deps.hostCommands.list = async () => ({
          version: 1,
          workspaceRevision: 1,
          commands: HOST_COMMAND_IDS.map((id) => ({
            id,
            title: id,
            enabled: true,
            parameters: { type: "object", properties: {}, additionalProperties: false },
          })),
        });
        deps.hostCommands.execute = async (request) => ({
          commandId: request.id,
          status: "completed",
          completed: ["workspace"],
        });
        if (
          [
            "cancel_book_text_task",
            "pause_book_text_task",
            "resume_book_text_task",
            "set_book_text_task_priority",
          ].includes(name)
        )
          params.taskId = (await deps.bookText.preparation!.start(BOOK_ID)).taskId;
        if (name === "edit_annotation")
          params.expectedRevision = (await deps.annotations.inspectAnnotation(String(params.annotationId)))!.revision;
        if (name === "apply_annotation_changes") {
          for (const change of params.changes as Record<string, unknown>[])
            change.expectedRevision = (await deps.annotations.inspectAnnotation(String(change.annotationId)))!.revision;
        }
        // The global thread names its books; a book thread tags its own.
        if (name === "tag_books" && scope.kind === "global") params.bookIds = [BOOK_ID];
        if (name === "update_user_profile") params.expectedRevision = (await deps.profile.readProfile()).revision;
        if (name === "manage_entity") params.expectedRevision = (await deps.entityRegistry.query()).revision;
        if (name === "export_context_bundle" || name === "read_context_bundle") {
          const selector = { kind: "user_profile_context" as const, scope: { kind: "user" as const } };
          params.kind = selector.kind;
          params.version = (await deps.contextBundles.capture(selector)).bundle.version;
        }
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
