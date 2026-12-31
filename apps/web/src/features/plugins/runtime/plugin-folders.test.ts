import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { initI18n } from "@/i18n";
import { emitAppEvent } from "@/platform/app-events";
import type { PluginBookAccess, PluginManifest } from "@/features/plugins/lib/plugin-types";
import { buildPluginContext } from "./plugin-context";
import { describeContext } from "./plugin-worker-host";

let native: NativeShell;
let stops: (() => Promise<void>)[] = [];
beforeAll(() => initI18n("en"));
beforeEach(() => {
  // Every activation looks for jobs it left.
  native = installNativeShell().answer("durable_job_list", []);
});
afterEach(async () => {
  for (const stop of stops) await stop();
  stops = [];
  native.restore();
});

function build(permissions: PluginManifest["permissions"] = ["service:folders"], access?: PluginBookAccess) {
  const built = buildPluginContext(
    { id: "keeper", name: "Keeper", version: "1.0.0", schemaVersion: 1, permissions, requires: {} },
    "0.8.0",
    [],
    access,
  );
  stops.push(async () => {
    built.lifecycle.stop();
    await built.lifecycle.drainCleanups();
  });
  return built;
}
function activate(...from: Parameters<typeof build>) {
  const built = build(...from);
  built.lifecycle.promote();
  return built;
}
const folder = { id: "f1", name: "Notes", path: "/Users/reader/Notes", state: "available" };
const revision = { revision: "sha256:aa", size: 5 };

test("the service comes with its permission alone, whole, through the Worker's shape", () => {
  expect(activate([]).context.services.folders).toBeUndefined();
  expect(describeContext(activate().context)).toMatchObject({
    services: { folders: { choose: "fn", list: "fn", observe: "fn", writeText: "fn", release: "fn" } },
  });
});

test("the host names the plugin in the dialog, and keeps the folder's path from it", async () => {
  const { folders } = activate().context.services;
  native.answer("plugin_folder_choose", folder).answer("plugin_folders_list", [folder]);
  expect(await folders!.choose()).toEqual({
    cancelled: false,
    folder: { id: "f1", name: "Notes", state: "available" },
  });
  expect(native.callsTo("plugin_folder_choose")).toEqual([
    { pluginId: "keeper", title: "Choose a folder for Keeper", replaces: null },
  ]);
  expect(await folders!.list()).toEqual([{ id: "f1", name: "Notes", state: "available" }]);

  native.answer("plugin_folder_choose", null);
  expect(await folders!.choose({ replaces: "f1" })).toEqual({ cancelled: true, folder: null });
  expect(native.callsTo("plugin_folder_choose")[1]).toMatchObject({ replaces: "f1" });
});

test("a write says what it replaces, and stays inside the folder", async () => {
  const { folders } = activate().context.services;
  native.answer("plugin_folder_write_text", revision).answer("plugin_folder_remove_file", null);
  expect(await folders!.writeText("f1", "sub/a.md", "hello", { expected: null })).toEqual(revision);
  expect(native.callsTo("plugin_folder_write_text")).toEqual([
    { pluginId: "keeper", id: "f1", relativePath: "sub/a.md", text: "hello", expected: null },
  ]);
  const bad = { code: "ui/invalid-target" };
  // Nothing said about what is there.
  await expect(folders!.writeText("f1", "a.md", "x", undefined as never)).rejects.toMatchObject(bad);
  await expect(folders!.writeText("f1", "a.md", "x", {} as never)).rejects.toMatchObject(bad);
  await expect(folders!.removeFile("f1", "a.md", { expected: null as never })).rejects.toMatchObject(bad);
  for (const path of ["../a.md", "/etc/hosts", "a\\b", "C:a", "a//b", "a/./b", ""])
    await expect(folders!.writeText("f1", path, "x", { expected: null })).rejects.toMatchObject(bad);
  await expect(folders!.writeText("f1", "a.md", "字".repeat(3_000_000), { expected: null })).rejects.toMatchObject(bad);
  expect(native.callsTo("plugin_folder_write_text")).toHaveLength(1);
  expect(native.callsTo("plugin_folder_remove_file")).toHaveLength(0);

  native.fail("plugin_folder_write_text", "plugin/folder-file-changed", "a.md");
  await expect(folders!.writeText("f1", "a.md", "x", { expected: "sha256:aa" })).rejects.toMatchObject({
    code: "plugin/folder-file-changed",
  });
});

test("a file's bytes pass through the activation's own resources, and leave with it", async () => {
  const built = activate();
  const { folders, resources } = built.context.services;
  native
    .answer("plugin_folder_open_file", { id: "native-1", size: 3, revision: "sha256:bb" })
    .answer("plugin_folder_write_resource", revision)
    .answer("resource_release", null);
  const file = await folders!.openFile("f1", "books/a.epub");
  expect(file).toMatchObject({ revision: "sha256:bb", resource: { name: "a.epub", size: 3, state: "ready" } });
  expect(file!.resource.id).not.toBe("native-1");
  expect(await resources.stat(file!.resource.id)).toMatchObject({ size: 3 });

  await folders!.writeResource("f1", "copy.epub", file!.resource.id, { expected: null });
  expect(native.callsTo("plugin_folder_write_resource")).toEqual([
    { pluginId: "keeper", id: "f1", relativePath: "copy.epub", resourceId: "native-1", expected: null },
  ]);
  await expect(folders!.writeResource("f1", "copy.epub", "native-1", { expected: null })).rejects.toMatchObject({
    code: "fs/not-found",
  });

  native.answer("plugin_folder_open_file", null);
  expect(await folders!.openFile("f1", "gone.epub")).toBeNull();

  built.lifecycle.stop();
  await built.lifecycle.drainCleanups();
  expect(native.callsTo("resource_release")).toEqual([{ id: "native-1" }]);
  expect(() => folders!.writeText("f1", "a.md", "x", { expected: null })).toThrow();
});

test("an observer hears of this plugin's folders only: now, and after each change", async () => {
  const { folders } = activate().context.services;
  let held = [folder];
  native.answer("plugin_folders_list", () => held);
  const heard: string[][] = [];
  const watching = folders!.observe((event) => {
    heard.push(event.folders.map(({ name }) => name));
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  await settle();
  held = [];
  emitAppEvent("plugin-folders-changed", { pluginId: "another" });
  await settle();
  emitAppEvent("plugin-folders-changed", { pluginId: "keeper" });
  await settle();
  expect(heard).toEqual([["Notes"], []]);
  watching.dispose();
  emitAppEvent("plugin-folders-changed", { pluginId: "keeper" });
  await settle();
  expect(heard).toHaveLength(2);
});

test("a plugin that starts watching as it is activated hears of its folders once it is", async () => {
  const built = build();
  native.answer("plugin_folders_list", [folder]);
  const heard: number[] = [];
  built.context.services.folders!.observe((event) => {
    heard.push(event.folders.length);
  });
  expect(native.callsTo("plugin_folders_list")).toEqual([]);
  built.lifecycle.promote();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(heard).toEqual([1]);
});

test("a failure tells the plugin and the log its code, never where the folder is", async () => {
  const { folders } = activate().context.services;
  const says = "Failed to open folder /Users/reader/Notes: not found";
  native
    .fail("plugin_folder_read_text", "plugin/folder-unavailable", says)
    .fail("plugin_folder_choose", "fs/not-found", says)
    .fail("plugin_folder_open_file", "fs/permission", says)
    .fail("plugin_folder_write_text", "fs/no-space", says);
  for (const [call, code] of [
    [folders!.readText("f1", "a.md"), "plugin/folder-unavailable"],
    [folders!.choose(), "fs/not-found"],
    [folders!.openFile("f1", "a.epub"), "fs/permission"],
    [folders!.writeText("f1", "a.md", "x", { expected: null }), "fs/no-space"],
  ] as const) {
    const error = await call.then(
      () => null,
      (reason: Error) => reason,
    );
    expect(error).toMatchObject({ code });
    expect(`${error!.message}${error!.stack}${JSON.stringify(error)}`).not.toContain("/Users/reader");
    expect(error!.cause).toBeUndefined();
  }
  expect(native.logs.some(({ message }) => message.includes("folders.writeText failed: fs/no-space"))).toBe(true);
  expect(native.logs.some(({ message }) => message.includes("/Users/reader"))).toBe(false);
});
