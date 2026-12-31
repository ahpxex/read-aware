/** A plugin's folders on its page, over the native commands as the desktop app answers them. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import type { InstalledPlugin } from "@/features/plugins";
import { describeError } from "@/i18n";
import { emitAppEvent } from "@/platform/app-events";
import { PluginFoldersGroup } from "./PluginFoldersGroup";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

const plugin: InstalledPlugin = {
  manifest: {
    id: "folder-notes",
    name: "Notes",
    version: "1.0.0",
    schemaVersion: 1,
    requires: {},
    permissions: ["service:folders"],
  },
  enabled: true,
};
const folder = (id: string, name: string, state = "available") => ({ id, name, path: `/home/reader/${name}`, state });

test("each folder says where it is, and why it cannot be reached; taking it back leaves the rest", async () => {
  let held = [folder("a", "Notes"), folder("b", "Old disk", "missing")];
  app.native
    .answer("plugin_folders_list", () => held)
    .answer("plugin_folder_take_back", ({ id }: { id: string }) => {
      held = held.filter((entry) => entry.id !== id);
      return null;
    });
  await app.render(<PluginFoldersGroup plugin={plugin} />);
  await app.screen.findByText("/home/reader/Notes");
  expect(app.screen.getByText("Can’t be found. It may have been moved, or its disk isn’t connected.")).toBeTruthy();

  await app.user.click(app.screen.getByRole("button", { name: "Take back Old disk" }));
  await eventually(() => expect(app.screen.queryByText("Old disk")).toBeNull());
  expect(app.screen.getByText("Notes")).toBeTruthy();
  expect(app.native.callsTo("plugin_folder_take_back")).toEqual([{ pluginId: "folder-notes", id: "b" }]);
});

test("without a folder there is no group; one handed over meanwhile appears", async () => {
  let held: ReturnType<typeof folder>[] = [];
  app.native.answer("plugin_folders_list", () => held);
  await app.render(<PluginFoldersGroup plugin={plugin} />);
  await eventually(() => expect(app.native.callsTo("plugin_folders_list")).toHaveLength(1));
  expect(app.screen.queryByRole("region", { name: "Folders" })).toBeNull();

  held = [folder("a", "Notes")];
  await act(async () => emitAppEvent("plugin-folders-changed", { pluginId: "another" }));
  expect(app.native.callsTo("plugin_folders_list")).toHaveLength(1);
  await act(async () => emitAppEvent("plugin-folders-changed", { pluginId: "folder-notes" }));
  await app.screen.findByRole("region", { name: "Folders" });
});

test("a list that cannot be read is an error, not an empty one; a failed take back keeps the folder", async () => {
  app.native.fail("plugin_folders_list", "db/error", "locked");
  await app.render(<PluginFoldersGroup plugin={plugin} />);
  await app.screen.findByText("The folders couldn’t be read.");

  app.native
    .answer("plugin_folders_list", [folder("a", "Notes")])
    .fail("plugin_folder_take_back", "db/error", "locked");
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await app.user.click(await app.screen.findByRole("button", { name: "Take back Notes" }));
  await app.screen.findByText("Couldn’t take back “Notes”");
  expect(app.screen.getByText(describeError({ code: "db/error" }).body)).toBeTruthy();
  expect(app.screen.getByText("Notes")).toBeTruthy();
});
