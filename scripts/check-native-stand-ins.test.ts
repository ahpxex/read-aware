import { expect, test } from "bun:test";
import { findNativeStandIns } from "./check-native-stand-ins";

const found = (source: string, file = "apps/web/src/features/library/lib/fixture.test.ts") =>
  findNativeStandIns(file, source).map(({ line, what }) => ({ line, what }));

test("a hand-installed __TAURI_INTERNALS__ is reported however it is written", () => {
  expect(
    found(
      [
        "Object.assign(dom.window, { __TAURI_INTERNALS__: { invoke } });",
        'Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true });',
        "(globalThis as any).window.__TAURI_INTERNALS__ = { invoke };",
        'window["__TAURI_INTERNALS__"] = { invoke };',
        "const fake = { setTimeout, __TAURI_INTERNALS__ };",
        'Reflect.defineProperty(window, "__TAURI_INTERNALS__", { value: {} });',
      ].join("\n"),
    ),
  ).toEqual([
    { line: 1, what: "defines __TAURI_INTERNALS__" },
    { line: 2, what: "defines __TAURI_INTERNALS__" },
    { line: 3, what: "assigns __TAURI_INTERNALS__" },
    { line: 4, what: "assigns __TAURI_INTERNALS__" },
    { line: 5, what: "defines __TAURI_INTERNALS__" },
    { line: 6, what: "defines __TAURI_INTERNALS__" },
  ]);
});

test("reading the marker, as isTauri() does, passes", () => {
  expect(
    found(
      [
        'const tauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;',
        "const internals = (window as any).__TAURI_INTERNALS__;",
        'Reflect.deleteProperty(window, "__TAURI_INTERNALS__");',
      ].join("\n"),
    ),
  ).toEqual([]);
});

test("spying on or replacing the IPC seam is reported, by alias or relative path", () => {
  expect(
    found(
      [
        'import * as ipc from "@/platform/ipc";',
        'import * as storagePolicyIpc from "../../../platform/ipc";',
        'spyOn(ipc, "invoke").mockResolvedValue(null);',
        'spyOn(storagePolicyIpc, "invoke");',
        'mock.module("@/platform/ipc", () => ({ invoke }));',
      ].join("\n"),
    ),
  ).toEqual([
    { line: 3, what: "spies on platform/ipc" },
    { line: 4, what: "spies on platform/ipc" },
    { line: 5, what: "replaces platform/ipc with mock.module" },
  ]);
  expect(
    found(['import * as ipc from "./ipc";', 'spyOn(ipc, "invoke");'].join("\n"), "apps/web/src/platform/x.test.ts"),
  ).toEqual([{ line: 2, what: "spies on platform/ipc" }]);
  expect(
    found(
      [
        'test("boot", async () => {',
        '  const ipc = await import("./ipc"),',
        '    environment = await import("./environment");',
        '  spyOn(ipc, "invoke");',
        '  spyOn(environment, "isTauri");',
        "});",
      ].join("\n"),
      "apps/web/src/platform/x.test.ts",
    ),
  ).toEqual([{ line: 4, what: "spies on platform/ipc" }]);
});

test("Tauri's IPC mock is the native shell's alone", () => {
  expect(found('import { mockIPC } from "@tauri-apps/api/mocks";')).toEqual([
    { line: 1, what: "imports Tauri's IPC mock" },
  ]);
});

test("spies on other modules and the native shell's own API pass", () => {
  expect(
    found(
      [
        'import * as environment from "@/platform/environment";',
        'import * as ipcHelpers from "@/features/plugins/lib/ipc-helpers";',
        'import { installNativeShell } from "@tests/helpers/native-shell";',
        'spyOn(environment, "isTauri").mockReturnValue(false);',
        'spyOn(ipcHelpers, "invoke");',
        'const native = installNativeShell().fail("commit_events", "db/locked", "database is locked");',
      ].join("\n"),
    ),
  ).toEqual([]);
});
