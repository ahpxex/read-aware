/**
 * Installing from a folder or a zip: the files are staged, the consent view
 * reads the manifest, and nothing runs until the user agrees. The native
 * staging area and the Workers are stood in for; the host is the real one.
 */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { standInPluginSandboxes, type PluginSandboxes } from "@tests/helpers/plugin-sandbox";
import { installedPluginsAtom } from "../state/installed-plugins";
import { preparePluginInstall, preparePluginZipInstall, uninstallPlugin } from "./plugin-host";
import type { PluginUpdateJournal } from "./plugin-update-journal";

const id = "prepared-proof";
const manifest = (patch: Record<string, unknown> = {}) =>
  JSON.stringify({ id, name: "Prepared proof", version: "1.0.0", schemaVersion: 1, requires: {}, ...patch });
const candidate = (text = manifest()) => ({ token: "candidate-1", id, manifest: text });

let dom: AppDom;
let sandboxes: PluginSandboxes;
let warn: ReturnType<typeof spyOn>;
const discarded = () => dom.native.callsTo("plugins_discard_candidate");
const installed = () => getDefaultStore().get(installedPluginsAtom);

beforeEach(async () => {
  dom = await installAppDom();
  sandboxes = standInPluginSandboxes();
  warn = spyOn(console, "warn").mockImplementation(() => {});
  getDefaultStore().set(installedPluginsAtom, []);
  const baseline = { pluginId: id, kv: {}, documents: [], schema: null };
  let journal: PluginUpdateJournal;
  dom.native
    .answer("plugin:app|version", "0.7.0")
    .answer("set_kv", null)
    .answer("delete_kv", null)
    .answer("plugins_stage_dir", candidate())
    .answer("plugins_stage_zip", candidate())
    .answer("plugins_discard_candidate", null)
    .answer("plugin_data_snapshot", baseline)
    .answer("plugins_update_begin", (args: { updateId: string; candidateToken: string }) => {
      journal = {
        updateId: args.updateId,
        pluginId: id,
        candidateToken: args.candidateToken,
        hadPrevious: false,
        baseline,
        phase: "prepared",
        accepted: null,
      };
      return journal;
    })
    .answer("plugins_update_accept", () => ({ ...journal, phase: "accepted", accepted: baseline }))
    .answer("plugins_update_finish", null)
    .answer("plugins_commit_candidate", { id, manifest: manifest(), builtin: false });
});

afterEach(async () => {
  sandboxes.restore();
  warn.mockRestore();
  await dom.cleanup();
});

test.each([
  ["a folder", preparePluginInstall, "plugins_stage_dir", { srcDir: "/picked" }],
  ["a zip", preparePluginZipInstall, "plugins_stage_zip", { zipPath: "/picked" }],
] as const)("%s is staged for consent without running or installing anything", async (_, prepare, command, args) => {
  const prepared = await prepare("/picked");
  expect(dom.native.callsTo(command)).toEqual([args]);
  expect(prepared.manifest).toMatchObject({ id, version: "1.0.0" });
  expect(sandboxes.starts).toEqual([]);
  expect(installed()).toEqual([]);
  expect(discarded()).toEqual([]);

  // Declining removes the staged files once, and the declined candidate cannot be installed any more.
  await prepared.discard();
  await prepared.discard();
  expect(discarded()).toEqual([{ token: "candidate-1" }]);
  await expect(prepared.complete({ mode: "all" })).rejects.toThrow("already been consumed");
  expect(sandboxes.starts).toEqual([]);
});

test("agreeing installs the staged plugin under the consented book access, once", async () => {
  const prepared = await preparePluginInstall("/picked");
  const grant = { mode: "book", bookId: "consented" } as const;
  const plugin = await prepared.complete(grant);
  expect(plugin).toMatchObject({ enabled: true, installSource: "local", bookAccess: grant });
  expect(sandboxes.starts).toEqual([{ id, version: "1.0.0", bookAccess: grant }]);
  expect(installed().map((entry) => entry.manifest.id)).toEqual([id]);
  expect(dom.native.callsTo("plugins_commit_candidate")).toHaveLength(1);
  // The candidate became the plugin: closing the view afterwards must not delete its files.
  await prepared.discard();
  expect(discarded()).toEqual([]);
  await expect(prepared.complete()).rejects.toThrow("already been consumed");

  dom.native.answer("plugins_uninstall", null).answer("plugin_docs_clear", null);
  await uninstallPlugin(id);
});

test.each([
  ["a manifest that is not JSON", "{"],
  ["a manifest of another plugin", manifest({ id: "someone-else" })],
  ["a manifest without a version", manifest({ version: undefined })],
])("%s is refused and its staged files are removed", async (_, text) => {
  dom.native.answer("plugins_stage_dir", candidate(text));
  await expect(preparePluginInstall("/picked")).rejects.toThrow();
  expect(discarded()).toEqual([{ token: "candidate-1" }]);

  // A failed clean-up is logged; the reason the plugin was refused is what the user sees.
  dom.native.fail("plugins_discard_candidate", "db/error", "busy");
  await expect(preparePluginInstall("/picked")).rejects.not.toMatchObject({ code: "db/error" });
});

test("a folder the shell cannot stage reports that, with nothing to clean up", async () => {
  dom.native.fail("plugins_stage_dir", "plugin/invalid-package", "no manifest.json");
  await expect(preparePluginInstall("/picked")).rejects.toMatchObject({ code: "plugin/invalid-package" });
  expect(discarded()).toEqual([]);
});
