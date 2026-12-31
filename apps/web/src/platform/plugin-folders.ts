/**
 * The folders readers hand to plugins, as this device keeps them
 * (src-tauri/src/plugin_folders). The native side shows the dialog, records
 * the choice and opens nothing outside it; no caller here names a path on the
 * reader's disk, only an ID and what lies below it.
 */
import {
  AppError,
  ERR_DESKTOP_ONLY,
  type PluginFolderRevision,
  type PluginFolderState,
  type PluginFolderText,
  type ResourceDirectoryPage,
  type ResourceDirectoryQuery,
} from "@read-aware/core";
import { emitAppEvent } from "./app-events";
import type { DomainActor } from "./domain-actor";
import { isTauri } from "./environment";
import { invoke } from "./ipc";

/** `path` is for the reader's own settings page; a plugin is never told. */
export type PluginFolder = { id: string; name: string; path: string | null; state: PluginFolderState };

function requireApp(): void {
  if (!isTauri()) throw new AppError(ERR_DESKTOP_ONLY, "Folders need the native app");
}

export const pluginFolders = {
  /** The system's own folder dialog; `null` when the reader closes it. */
  async choose(
    pluginId: string,
    title: string,
    replaces: string | null,
    actor?: DomainActor,
  ): Promise<PluginFolder | null> {
    requireApp();
    const folder = await invoke<PluginFolder | null>("plugin_folder_choose", { pluginId, title, replaces });
    if (folder) emitAppEvent("plugin-folders-changed", { pluginId }, actor);
    return folder;
  },
  /** The browser preview has no folders to hand over. */
  async list(pluginId: string): Promise<PluginFolder[]> {
    return isTauri() ? invoke<PluginFolder[]>("plugin_folders_list", { pluginId }) : [];
  },
  /** The files in the folder stay. */
  async takeBack(pluginId: string, id: string, actor?: DomainActor): Promise<void> {
    requireApp();
    await invoke("plugin_folder_take_back", { pluginId, id });
    emitAppEvent("plugin-folders-changed", { pluginId }, actor);
  },
  entries: (pluginId: string, id: string, query: ResourceDirectoryQuery) =>
    invoke<ResourceDirectoryPage>("plugin_folder_entries", { pluginId, id, query }),
  readText: (pluginId: string, id: string, relativePath: string) =>
    invoke<PluginFolderText | null>("plugin_folder_read_text", { pluginId, id, relativePath }),
  /** Seals a copy of the file as a native resource. */
  openFile: (pluginId: string, id: string, relativePath: string) =>
    invoke<{ id: string; size: number; revision: string } | null>("plugin_folder_open_file", {
      pluginId,
      id,
      relativePath,
    }),
  writeText: (pluginId: string, id: string, relativePath: string, text: string, expected: string | null) =>
    invoke<PluginFolderRevision>("plugin_folder_write_text", { pluginId, id, relativePath, text, expected }),
  writeResource: (pluginId: string, id: string, relativePath: string, resourceId: string, expected: string | null) =>
    invoke<PluginFolderRevision>("plugin_folder_write_resource", {
      pluginId,
      id,
      relativePath,
      resourceId,
      expected,
    }),
  removeFile: (pluginId: string, id: string, relativePath: string, expected: string) =>
    invoke<void>("plugin_folder_remove_file", { pluginId, id, relativePath, expected }),
  moveFile: (pluginId: string, id: string, from: string, to: string, expected: string) =>
    invoke<void>("plugin_folder_move_file", { pluginId, id, from, to, expected }),
};

export type PluginFolderSource = typeof pluginFolders;
