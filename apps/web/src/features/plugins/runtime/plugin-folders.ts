/**
 * Folders 1.0 (`service:folders`): a folder the reader hands to this plugin,
 * which it then reads and writes until they take it back, across restarts.
 * The native side holds every promise about them
 * (apps/desktop/src-tauri/src/plugin_folders): only a folder the reader chose,
 * nothing hidden, and no write over a file the plugin has not seen as it is.
 * This side names the plugin in the dialog, keeps the folder's path from it,
 * and passes bytes through the activation's own resources.
 */
import {
  AppError,
  ERR_IPC_UNKNOWN,
  errorCode,
  PLUGIN_FOLDER_TEXT_MAX_BYTES,
  type PluginFolderRef,
  type PluginFolderWrite,
} from "@read-aware/core";
import type { PluginDisposable, PluginHostServices } from "@read-aware/plugin-types";
import { observeSnapshot } from "@/domain/snapshot-observation";
import { i18n } from "@/i18n";
import { onAppEvent } from "@/platform/app-events";
import { copyEventCause, type DomainActor } from "@/platform/domain-actor";
import { createLogger } from "@/platform/logger";
import { pluginFolders, type PluginFolder, type PluginFolderSource } from "@/platform/plugin-folders";
import { directoryPath, directoryQuery, type ResourceOwner } from "@/services/resource-owner";
import type { PluginLifecycleController } from "./plugin-lifecycle";

const log = createLogger("plugin-folders");

export type PluginFoldersService = NonNullable<PluginHostServices["folders"]>;

const invalid = (detail: string) => new AppError("ui/invalid-target", `Invalid folder request: ${detail}`);

function folderId(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 256) throw invalid("folder ID");
  return value;
}

/** Said on every write: a plugin that does not know what it replaces must read first. */
function expectedRevision(options: PluginFolderWrite): string | null {
  const expected = options?.expected;
  if (expected !== null && (typeof expected !== "string" || !expected || expected.length > 256))
    throw invalid("expected must be the file's revision, or null for a new file");
  return expected;
}

function presentRevision(options: { expected: string }): string {
  const expected = expectedRevision(options);
  if (expected === null) throw invalid("expected must be the file's revision");
  return expected;
}

/**
 * The native side says what failed with the path it failed on. That path is
 * where the reader keeps things and, in a file's name, often what they read:
 * neither the plugin nor the log, which a reader may send on, is told more
 * than which call it was and the code.
 */
function withoutPath<A extends unknown[], T>(call: string, run: (...args: A) => Promise<T>) {
  return async (...args: A): Promise<T> => {
    try {
      return await run(...args);
    } catch (error) {
      const code = errorCode(error) ?? ERR_IPC_UNKNOWN;
      log.warn(`folders.${call} failed: ${code}`);
      throw new AppError(code, `folders.${call} failed`);
    }
  };
}

const keepingPaths = (source: PluginFolderSource): PluginFolderSource => ({
  choose: withoutPath("choose", source.choose),
  list: withoutPath("list", source.list),
  takeBack: withoutPath("release", source.takeBack),
  entries: withoutPath("entries", source.entries),
  readText: withoutPath("readText", source.readText),
  openFile: withoutPath("openFile", source.openFile),
  writeText: withoutPath("writeText", source.writeText),
  writeResource: withoutPath("writeResource", source.writeResource),
  removeFile: withoutPath("removeFile", source.removeFile),
  moveFile: withoutPath("moveFile", source.moveFile),
});

/** Without the path: it holds the reader's user name and how they keep their files. */
const toRef = ({ id, name, state }: PluginFolder): PluginFolderRef => ({ id, name, state });

export function createPluginFolders(
  pluginId: string,
  /** The plugin's name in the current app language, for the dialog's title. */
  pluginName: () => string,
  lifecycle: Pick<PluginLifecycleController, "assertActive" | "read" | "signal">,
  resources: Pick<ResourceOwner, "adopt" | "deliver">,
  track: (factory: () => PluginDisposable) => PluginDisposable,
  actor: DomainActor,
  native: PluginFolderSource = pluginFolders,
): PluginFoldersService {
  const source = keepingPaths(native);
  const list = async () => (await source.list(pluginId)).map(toRef);
  /** A write is not taken back once it is on its way: its receipt is what the next one names. */
  const write = <T>(operation: string, run: () => Promise<T>): Promise<T> => {
    lifecycle.assertActive(operation);
    return run();
  };
  return {
    choose: (options = {}) =>
      write("services.folders.choose", async () => {
        const replaces = options.replaces === undefined ? null : folderId(options.replaces);
        const title = i18n.t("folderPickTitle", { ns: "plugins", plugin: pluginName() });
        const folder = await source.choose(pluginId, title, replaces, actor);
        return { cancelled: folder === null, folder: folder && toRef(folder) };
      }),
    list: () => lifecycle.read("services.folders.list", list),
    observe: (handler) => {
      if (typeof handler !== "function") throw invalid("expected a callback");
      lifecycle.assertActive("services.folders.observe");
      return track(() => ({
        dispose: observeSnapshot(
          list,
          (notify) =>
            onAppEvent("plugin-folders-changed", (event) => {
              if (event.pluginId === pluginId) notify(event);
            }),
          async (folders, cause) => handler(copyEventCause(cause, { folders: await folders })),
          (error) => log.warn(`folder observer of "${pluginId}" failed`, error),
          actor,
        ),
      }));
    },
    entries: (id, query) =>
      lifecycle.read("services.folders.entries", async () =>
        source.entries(pluginId, folderId(id), directoryQuery(query ?? {})),
      ),
    readText: (id, path) =>
      lifecycle.read("services.folders.readText", async () =>
        source.readText(pluginId, folderId(id), directoryPath(path)),
      ),
    openFile: (id, path) =>
      lifecycle.read("services.folders.openFile", async () => {
        const folder = folderId(id),
          file = directoryPath(path);
        const opened = await resources.adopt(async () => {
          const native = await source.openFile(pluginId, folder, file);
          return native && { ...native, name: file.split("/").at(-1)!, mimeType: "application/octet-stream" };
        }, lifecycle.signal);
        return opened && { resource: opened.ref, revision: opened.value.revision };
      }),
    writeText: (id, path, text, options) =>
      write("services.folders.writeText", async () => {
        if (typeof text !== "string") throw invalid("text");
        // A UTF-16 unit is at most three bytes: only a text near the limit is measured.
        if (
          text.length > PLUGIN_FOLDER_TEXT_MAX_BYTES ||
          (text.length * 3 > PLUGIN_FOLDER_TEXT_MAX_BYTES &&
            new TextEncoder().encode(text).length > PLUGIN_FOLDER_TEXT_MAX_BYTES)
        )
          throw invalid("text is over 8 MiB; write it from a resource");
        return source.writeText(pluginId, folderId(id), directoryPath(path), text, expectedRevision(options));
      }),
    writeResource: (id, path, resourceId, options) =>
      write("services.folders.writeResource", async () => {
        const folder = folderId(id),
          file = directoryPath(path),
          expected = expectedRevision(options);
        return resources.deliver(
          resourceId,
          (native) => source.writeResource(pluginId, folder, file, native, expected),
          lifecycle.signal,
        );
      }),
    removeFile: (id, path, options) =>
      write("services.folders.removeFile", async () =>
        source.removeFile(pluginId, folderId(id), directoryPath(path), presentRevision(options)),
      ),
    moveFile: (id, from, to, options) =>
      write("services.folders.moveFile", async () =>
        source.moveFile(pluginId, folderId(id), directoryPath(from), directoryPath(to), presentRevision(options)),
      ),
    release: (id) => write("services.folders.release", async () => source.takeBack(pluginId, folderId(id), actor)),
  };
}
