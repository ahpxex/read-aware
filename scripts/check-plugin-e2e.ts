/**
 * Requires every built-in plugin to ship with its own desktop end-to-end
 * test: `apps/desktop/e2e/plugin-<id>.e2e.ts`, calling `test(` at least once.
 * A plugin the app embeds is part of the product; its main flow is proven in
 * the running app, not only by its unit tests (docs/development/e2e-testing.md).
 *
 * The built-in set is read from the `include_dir!` lines of
 * `apps/desktop/src-tauri/src/plugin_bundled.rs`, as the desktop crate's
 * build script reads it, and each embedded directory's manifest names the
 * plugin's id, so there is no second list to keep in step.
 *
 *   bun scripts/check-plugin-e2e.ts
 */
import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

const ROOT = resolve(import.meta.dir, "..");
const CRATE = join(ROOT, "apps/desktop/src-tauri");
const BUNDLED = join(CRATE, "src/plugin_bundled.rs");
const E2E = join(ROOT, "apps/desktop/e2e");
const EMBEDDED = '"$CARGO_MANIFEST_DIR/';

/** The ids of the embedded plugins, from the manifests of the directories `plugin_bundled.rs` embeds. */
function bundledPluginIds(): string[] {
  const directories = readFileSync(BUNDLED, "utf8")
    .split(EMBEDDED)
    .slice(1)
    .map((rest) => rest.split('"')[0]!)
    // `plugins/<name>/dist` is the build output; the manifest sits beside the plugin's source.
    .map((path) => resolve(CRATE, path, ".."));
  if (directories.length === 0) throw new Error(`No embedded plugin directories found in ${relative(ROOT, BUNDLED)}`);
  return directories.map((directory) => {
    const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8")) as { id?: unknown };
    if (typeof manifest.id !== "string") throw new Error(`${relative(ROOT, directory)}/manifest.json names no id`);
    return manifest.id;
  });
}

/** Whether the file calls `test(…)`: a comment or `test.skip`/`test.todo` does not count. */
function callsTest(file: string): boolean {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node): boolean =>
    (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "test") ||
    (ts.forEachChild(node, visit) ?? false);
  return visit(source);
}

const missing: string[] = [];
const ids = bundledPluginIds();
for (const id of ids) {
  const file = join(E2E, `plugin-${id}.e2e.ts`);
  if (!existsSync(file)) missing.push(`${relative(ROOT, file)} does not exist`);
  else if (!callsTest(file)) missing.push(`${relative(ROOT, file)} calls no test(…)`);
}

if (missing.length > 0) {
  console.error(
    `${missing.length} built-in plugin(s) without their own e2e test. Each plugin plugin_bundled.rs embeds drives its main flow in apps/desktop/e2e/plugin-<id>.e2e.ts:`,
  );
  for (const line of missing) console.error(`  ${line}`);
  process.exit(1);
}
console.log(`All ${ids.length} built-in plugins have their own e2e test.`);
