import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig(({ isSsrBuild }) => ({
  // The path alias declared in tsconfig.json (compilerOptions.paths).
  resolve: { alias: [{ find: /^@\//, replacement: `${fileURLToPath(new URL("./src", import.meta.url))}/` }] },
  plugins: [
    tailwindcss(),
    // Router plugin must run before the React plugin so generated routes are transformed.
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
  ],
  build: {
    // The SSR pass only produces the prerender entry (scripts/prerender.mjs);
    // static assets already live in the client dist/.
    copyPublicDir: !isSsrBuild,
  },
  server: {
    // Distinct from the web app (5173) so both can run side by side.
    port: 5175,
    strictPort: true,
    // The Worker's part (src/worker.ts): the marketplace registry, same-origin.
    proxy: {
      "/plugins/registry.json": {
        target: "https://raw.githubusercontent.com/ahpxex/readaware-plugins/main/registry.json",
        changeOrigin: true,
        ignorePath: true,
      },
    },
  },
}));
