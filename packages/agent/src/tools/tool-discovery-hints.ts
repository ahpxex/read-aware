/**
 * What discovery knows about a tool beyond its own text.
 *
 * `keywords` are the words a reader's request uses that the tool's name, label
 * and description do not ("favorite" for a tool that says "star"). `companions`
 * are tools the task cannot be finished without (a preview before its commit, a
 * list that yields the ids an action takes); they load together so one
 * discovery is enough. Keep both short: a keyword on many tools stops meaning
 * anything, and every companion costs a schema.
 */
export interface ToolDiscoveryHint {
  keywords?: readonly string[];
  companions?: readonly string[];
}

export const TOOL_DISCOVERY_HINTS: Readonly<Record<string, ToolDiscoveryHint>> = {
  // Shelf
  update_book: {
    keywords: [
      "favorite",
      "favourite",
      "unstar",
      "rename",
      "retitle",
      "mark finished",
      "unread",
      "several books",
      "rate",
      "stars",
      "score",
    ],
  },
  edit_book_metadata: {
    keywords: [
      "publisher",
      "isbn",
      "series",
      "volume",
      "subtitle",
      "translator",
      "description",
      "blurb",
      "correct",
      "fix",
    ],
  },
  tag_books: { keywords: ["tag", "label", "categorize", "organize", "genre"], companions: ["manage_tags"] },
  manage_tags: { keywords: ["tags", "labels", "rename tag", "merge tags", "untag"] },
  look_up_book_metadata: {
    keywords: ["douban", "goodreads", "open library", "fetch", "online", "rating", "missing information", "enrich"],
  },
  delete_books: { keywords: ["remove", "shelf", "trash", "bulk", "several", "many"] },
  export_book_files: { keywords: ["export book", "save book", "epub", "pdf", "copy out", "original file"] },
  list_collections: { keywords: ["folder", "group", "category", "shelf"] },
  manage_collection: {
    keywords: ["folder", "group", "organize", "move", "category"],
    companions: ["list_collections"],
  },
  delete_collection: { keywords: ["folder", "group", "remove"], companions: ["list_collections"] },
  check_book_files: {
    keywords: [
      "missing",
      "exists",
      "lost",
      "gone",
      "broken",
      "placeholder",
      "fake",
      "ghost",
      "cannot open",
      "downloaded",
      "local",
      "cloud",
      "source",
      "storage",
    ],
  },
  list_duplicate_books: {
    keywords: ["duplicate", "copies", "same file", "dedupe"],
    companions: ["merge_duplicate_books"],
  },
  merge_duplicate_books: {
    keywords: ["duplicate", "combine", "dedupe"],
    companions: ["list_duplicate_books"],
  },

  import_book: { keywords: ["add book", "upload", "open file", "download book", "epub", "pdf", "mobi", "supported"] },

  // Reading statistics and state
  query_reading_stats: {
    keywords: ["statistics", "duration", "hours", "minutes", "streak", "history", "how long", "time spent"],
  },
  get_reading_session: { keywords: ["position", "cursor", "selection", "current page", "where am"] },
  get_book_text_status: { keywords: ["extraction", "indexed", "prepared"] },
  prepare_book_text: {
    keywords: ["extract", "index", "rebuild", "re-extract"],
    companions: ["get_book_text_status"],
  },

  // Annotations and bookmarks
  create_annotation: {
    keywords: ["highlight", "note", "underline", "mark passage", "annotate"],
    companions: ["get_reading_session", "find_book_locations"],
  },
  apply_annotation_changes: {
    keywords: ["edit note", "recolor", "change highlight", "annotate", "remove highlight", "remove note", "delete"],
  },
  list_bookmarks: { keywords: ["saved place", "saved position"] },
  save_bookmark: { keywords: ["remember place", "save position"] },
  set_spoiler_protection: { keywords: ["spoil", "spoilers", "stop spoiling", "don't mind spoilers"] },
  manage_bookmark: { keywords: ["saved place", "jump"], companions: ["list_bookmarks"] },

  // Book content beyond the core reading tools
  // Its result reports the book's text status; an "unsearched" answer sends the model to check it.
  find_book_locations: { keywords: ["locate", "exact text", "range", "where"], companions: ["get_book_text_status"] },
  list_book_navigation_targets: { keywords: ["page list", "landmarks", "toc"] },
  draw_figure: { keywords: ["mind map", "timeline", "diagram", "chart", "graph", "draw", "visualize"] },
  list_book_images: {
    keywords: ["picture", "figure", "illustration", "photo"],
    companions: ["present_book_image"],
  },
  present_book_image: {
    keywords: ["picture", "figure", "illustration", "map", "show in reply"],
    companions: ["list_book_images"],
  },
  read_book_image: { keywords: ["picture", "figure", "look at", "describe"], companions: ["list_book_images"] },
  query_book_references: { keywords: ["footnote", "endnote", "citation"] },
  manage_book_graph: { keywords: ["characters", "knowledge graph", "relationships", "digest"] },

  // Reader
  navigate_reading: { keywords: ["next page", "previous page", "turn page", "go back", "close book", "chapter"] },
  control_read_aloud: { keywords: ["tts", "speech", "voice", "listen", "narrate", "audio"] },
  configure_reading_mode: { keywords: ["sentence mode", "focus mode", "scroll", "paged"] },
  reset_reading_settings: { keywords: ["defaults", "restore", "font", "theme"] },

  // Memory and profile
  manage_memory: { keywords: ["forget", "correct", "pin", "delete memory"] },
  update_user_profile: { keywords: ["about me", "edit profile"] },

  // Conversation
  manage_conversation: { keywords: ["clear chat", "new thread", "rename chat", "history"] },
  ask_user_form: { keywords: ["several questions", "inputs"] },

  // Files
  export_data: {
    keywords: ["everything", "all my data", "archive", "download my data", "leave", "migrate", "json", "zip", "backup"],
  },
  read_file: { keywords: ["open document", "my file", "pick file", "txt", "markdown", "csv"] },
  export_text_file: { keywords: ["save", "download", "markdown", "notes file", "txt"] },
  copy_to_clipboard: { keywords: ["copy", "paste"] },

  // App surface
  get_workspace: { keywords: ["current screen", "selected books", "what is open"] },
  navigate_app: {
    keywords: ["go to", "open settings", "shelf", "statistics page", "notes page"],
    companions: ["get_workspace"],
  },

  // Sync and updates
  get_sync_status: { keywords: ["cloud", "devices", "last synced", "quota"] },
  sync_now: { keywords: ["cloud", "synchronize", "upload", "webdav"], companions: ["get_sync_status"] },
  get_software_update: { keywords: ["new version", "upgrade app", "changelog"] },

  // Plugins
  list_installed_plugins: { keywords: ["extensions", "addons"] },
  list_plugin_services: { keywords: ["plugin api"] },
  call_plugin_service: { keywords: ["plugin api"], companions: ["list_plugin_services"] },
  list_plugin_schedules: { keywords: ["scheduled", "recurring", "automation"] },
  manage_plugin_schedule: { keywords: ["scheduled", "recurring", "run now"], companions: ["list_plugin_schedules"] },
};
