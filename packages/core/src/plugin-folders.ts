import type { ResourceRef } from "./resources";

/** Whether a folder can be reached now: `missing` is moved, deleted or on a disk that is away;
 * `denied` is a system that does not let the app in. */
export type PluginFolderState = "available" | "missing" | "denied";

/** A folder the reader handed to one plugin, for as long as they like. The plugin knows it by
 * this ID and its name; where it is stays between the reader and the host. */
export type PluginFolderRef = { id: string; name: string; state: PluginFolderState };

/** What a file is now: the next write names it, or is refused (`plugin/folder-file-changed`). */
export type PluginFolderRevision = { revision: string; size: number };
export type PluginFolderText = PluginFolderRevision & { text: string };
/** A sealed copy of a file's bytes as they were at `revision`. */
export type PluginFolderFile = { resource: ResourceRef; revision: string };
/** The revision the plugin last saw at this path; `null` when it saw no file there. */
export type PluginFolderWrite = { expected: string | null };

/** Text read or written in one call; a larger file goes through a resource. */
export const PLUGIN_FOLDER_TEXT_MAX_BYTES = 8 * 1024 * 1024;
