import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import { execFileSync } from "node:child_process";
import { defineConfig, type UserConfig } from "vite";
import { archiveSourcemaps } from "./build/archive-sourcemaps";
import { countCoverage } from "./build/count-coverage";
import { olderWebViews } from "./build/older-webviews";
import { pathAliases } from "./build/path-aliases";
import { pluginSandboxPolicy, workerEntryFileName } from "./build/plugin-sandbox-policy";

// Set by the Tauri CLI during `tauri android/ios dev`: the host machine's LAN
// address, so the webview on the device/emulator can reach this dev server.
const tauriDevHost = process.env.TAURI_DEV_HOST;

/**
 * The commit this bundle was built from, stamped into the diagnostics bundle
 * so a report can be checked against the source maps archived for its build
 * (scripts/symbolicate-diagnostics.ts). Read from the checked-out tree: a
 * manually dispatched release workflow checks out the tag while GITHUB_SHA
 * names the branch it was dispatched from. `-dirty` marks a local build from
 * a worktree with uncommitted changes, whose maps exist only on that machine;
 * CI steps may touch the tree, so it is not applied there.
 */
function buildCommit(): string {
  try {
    const run = (args: string[]) =>
      execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const commit = run(["rev-parse", "HEAD"]).trim();
    if (process.env.GITHUB_ACTIONS) return commit;
    return run(["status", "--porcelain"]).trim() ? `${commit}-dirty` : commit;
  } catch {
    // Not a git checkout (a source tarball): the bundle says so instead of guessing.
    return process.env.GITHUB_SHA ?? "unknown";
  }
}

const commit = buildCommit();

/** Set by `bun run test:e2e:coverage` alone: this build counts what runs in it (build/count-coverage.ts). */
const coverageMap = process.env.READAWARE_COVERAGE_MAP;

/**
 * The app's Vite config. Storybook (its dev server, and the story tests in
 * vitest.config.ts) renders stories rather than the app: no route generation,
 * no plugin-sandbox CSP and no source-map archive.
 */
export function readAwareViteConfig({ storybook: isStorybook }: { storybook: boolean }): UserConfig {
  return {
    resolve: { alias: pathAliases },
    // Ground truth for "where is the dev machine?" — baked into the bundle so
    // runtime code (the dev relay URL, sync-scheduler.ts) never has to guess it
    // from the page host. Empty on desktop dev and in production builds.
    define: {
      "import.meta.env.VITE_TAURI_DEV_HOST": JSON.stringify(tauriDevHost ?? ""),
      "import.meta.env.VITE_BUILD_COMMIT": JSON.stringify(commit),
    },
    // Maps for exactly the bytes that ship, written beside them and moved out of
    // dist/ before anything can bundle it (build/archive-sourcemaps.ts).
    build: { sourcemap: isStorybook || coverageMap ? false : "hidden" },
    css: { postcss: { plugins: olderWebViews() } },
    plugins: [
      coverageMap && countCoverage(coverageMap),
      pluginSandboxPolicy(!isStorybook),
      tailwindcss(),
      // Router plugin must run before the React plugin so generated routes are transformed.
      // autoCodeSplitting stays OFF: this is a single-route app, so a per-route
      // chunk only adds a boot roundtrip (and a flash of pending UI) — heavy
      // surfaces are split at the component level in App.tsx instead.
      !isStorybook && tanstackRouter({ target: "react", autoCodeSplitting: false }),
      react(),
      !isStorybook && !coverageMap && archiveSourcemaps(commit),
    ].filter(Boolean),
    worker: {
      rollupOptions: { output: { entryFileNames: workerEntryFileName } },
    },
    server: {
      // Fixed port so the Tauri desktop shell can point its devUrl here.
      port: 5173,
      strictPort: true,
      // Mobile dev: expose the server on the LAN and pin HMR to the host address
      // (the default HMR endpoint would resolve to the device itself).
      // Mobile dev: bind every interface (a phone dials the LAN address while
      // the desktop instances and the Android emulator's 10.0.2.2 alias keep
      // using loopback); HMR still advertises the address devices can reach.
      host: tauriDevHost ? "0.0.0.0" : false,
      hmr: tauriDevHost ? { protocol: "ws", host: tauriDevHost, port: 5174 } : undefined,
    },
  };
}

export default defineConfig(readAwareViteConfig({ storybook: process.argv.some((arg) => arg.includes("storybook")) }));
