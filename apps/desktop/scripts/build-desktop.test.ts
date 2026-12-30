import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bundledCli, requestedTarget } from "./build-desktop";

test("the CLI is built for the target the bundles are built for", () => {
  expect(requestedTarget(["--target", "x86_64-apple-darwin"])).toBe("x86_64-apple-darwin");
  expect(requestedTarget(["--bundles", "app", "--target=aarch64-apple-darwin"])).toBe("aarch64-apple-darwin");
  expect(requestedTarget(["-t", "x86_64-pc-windows-msvc", "--ci"])).toBe("x86_64-pc-windows-msvc");
  expect(requestedTarget(["--bundles", "app"])).toBeUndefined();
});

test("the CLI is bundled where the app looks for it", () => {
  const native = readFileSync(join(import.meta.dir, "../src-tauri/src/command_line_tool/mod.rs"), "utf8");
  const name = /const BUNDLED_NAME: &str = "([^"]+)"/.exec(native)?.[1];
  expect(bundledCli("aarch64-apple-darwin")).toEqual({
    file: `${name}-aarch64-apple-darwin`,
    config: { bundle: { externalBin: [`../../../target/bundled-cli/${name}`] } },
  });
  expect(native).toContain('with_file_name("cli")');
  expect(bundledCli("x86_64-pc-windows-msvc")).toEqual({
    file: "ra.exe",
    config: { bundle: { resources: { "../../../target/bundled-cli/ra.exe": "cli/ra.exe" } } },
  });
});
