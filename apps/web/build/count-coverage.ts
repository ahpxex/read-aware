import { mkdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { createInstrumenter } from "istanbul-lib-instrument";
import type { Plugin } from "vite";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
/** The product code whose use is counted: not tests, stories or generated routes. */
const COUNTED = /^(?:apps\/web|packages\/(?:agent|core|ui))\/src\/.+\.tsx?$/;
const NOT_COUNTED = /\.(?:test|stories|gen|d)\.tsx?$/;

/**
 * Makes a build that counts which of its functions, statements and branches
 * run, in `window.__coverage__`, and writes what there is to count to
 * `mapFile`. For the desktop e2e coverage run only
 * (apps/desktop/scripts/e2e-coverage.ts); it works on the TypeScript as
 * written, so positions are the source's own. Code in workers counts in the
 * worker, where nobody reads it.
 */
export function countCoverage(mapFile: string): Plugin {
  const files: Record<string, unknown> = {};
  const instrumenter = createInstrumenter({
    esModules: true,
    compact: false,
    parserPlugins: ["typescript", "jsx"],
    // The default finds the global through `new Function`, which the app's CSP refuses.
    coverageGlobalScope: "globalThis",
    coverageGlobalScopeFunc: false,
  });
  return {
    name: "readaware-count-coverage",
    enforce: "pre",
    transform(code, id) {
      const path = relative(REPO_ROOT, id).split("\\").join("/");
      if (!COUNTED.test(path) || NOT_COUNTED.test(path)) return null;
      const counted = instrumenter.instrumentSync(code, path);
      const { statementMap, fnMap, branchMap } = instrumenter.lastFileCoverage();
      files[path] = { statementMap, fnMap, branchMap };
      return { code: counted, map: null };
    },
    async closeBundle() {
      await mkdir(dirname(mapFile), { recursive: true });
      await writeFile(mapFile, JSON.stringify(files));
    },
  };
}
