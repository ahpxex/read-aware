/**
 * What the agent can do beyond what every conversation holds, by what a reader
 * would ask for.
 *
 * The model always sees this index: one line per group, in the description of
 * get_host_capabilities. The schemas come with the group when a task needs it,
 * so the whole job (find the target, change it, check it) is in hand after one
 * step. A tool may sit in two groups when two jobs cannot be done without it.
 * Every host tool is either always present (registry) or in a group here; a
 * test keeps it so.
 *
 * Write a summary in the reader's terms, not the tools'. Keep a group to what
 * one request uses: every schema in it is paid for on each later request.
 */
export const TOOL_GROUPS = {
  marks: {
    summary: "highlight a passage, write a note, change or delete either",
    tools: ["create_annotation", "apply_annotation_changes", "get_reading_session", "find_book_locations"],
  },
  bookmarks: {
    summary: "keep the current page; list, rename, open or delete kept places",
    tools: ["save_bookmark", "list_bookmarks", "manage_bookmark"],
  },
  book_images: {
    summary: "find, look at or show the pictures printed in a book",
    tools: ["list_book_images", "present_book_image", "read_book_image"],
  },
  references: {
    summary: "footnotes, endnotes and citations; printed page numbers; where exact words stand",
    tools: ["query_book_references", "list_book_navigation_targets", "find_book_locations"],
  },
  reading_stats: {
    summary: "time spent reading, by book, day or hour; streaks and trends",
    tools: ["query_reading_stats"],
  },
  organize: {
    summary: "star, rate, rename or tag books, mark them finished, put them in collections",
    tools: ["update_book", "tag_books", "manage_tags", "list_collections", "manage_collection", "delete_collection"],
  },
  cleanup: {
    summary: "delete books; find books whose file is gone; find and merge duplicates",
    tools: ["delete_books", "check_book_files", "list_duplicate_books", "merge_duplicate_books"],
  },
  book_details: {
    summary: "publisher, series, ISBN, description and the like; look them up online; fiction or not",
    tools: ["edit_book_metadata", "look_up_book_metadata", "classify_book"],
  },
  settings: {
    summary: "read or change any setting of the app or of reading: theme, font, size, layout",
    tools: ["get_settings", "get_setting_options", "update_settings", "reset_reading_settings"],
  },
  reader: {
    summary: "open a book or a place in it, show a page of the app, read aloud or sentence by sentence",
    tools: ["open_book", "navigate_app", "control_read_aloud", "configure_reading_mode"],
  },
  files: {
    summary: "add a book from a file or link; read a file; save books, notes or all data to files; copy text",
    tools: ["import_book", "read_file", "export_book_files", "export_text_file", "export_data", "copy_to_clipboard"],
  },
  profile: {
    summary: "the reader's own profile; correct, pin or forget something you remember",
    tools: ["get_user_profile", "update_user_profile", "manage_memory", "onboard_reader"],
  },
  conversations: {
    summary: "start, switch, rename, clear or delete a conversation",
    tools: ["manage_conversation"],
  },
  app: {
    summary: "sync, software updates, installed plugins and the services they offer",
    tools: [
      "get_sync_status",
      "sync_now",
      "get_software_update",
      "list_installed_plugins",
      "list_plugin_services",
      "call_plugin_service",
    ],
  },
  form: {
    summary: "ask the reader several questions on one card",
    tools: ["ask_user_form"],
  },
} as const satisfies Record<string, { summary: string; tools: readonly string[] }>;

export type ToolGroupName = keyof typeof TOOL_GROUPS;
export const TOOL_GROUP_NAMES = Object.keys(TOOL_GROUPS) as ToolGroupName[];
/** The groups one call may ask for: a request rarely spans more, and the loadout holds no more. */
export const MAX_GROUPS_PER_CALL = 3;
