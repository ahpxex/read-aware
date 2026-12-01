import { join, resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { evalDataPlugin } from "./server/plugin";

const REPO_ROOT = resolve(__dirname, "../../..");

export default defineConfig({
  root: __dirname,
  plugins: [
    tailwindcss(),
    react(),
    evalDataPlugin({
      evalRoots: [join(REPO_ROOT, ".eval"), join(REPO_ROOT, "packages/agent/.eval")],
      // READAWARE_TRACES_DIR points the 错误分析 pages at another traces root (a copy for testing).
      tracesRoot: process.env.READAWARE_TRACES_DIR ?? join(REPO_ROOT, ".eval/traces"),
    }),
  ],
  server: { host: "127.0.0.1" },
});
