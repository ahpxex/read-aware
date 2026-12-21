/**
 * Story tests: every story under packages/ui and apps/web, rendered in
 * headless Chromium with the Storybook preview, its play function run and the
 * a11y addon's axe checks applied. `bun run test:stories` runs them; the unit
 * and component suites stay on `bun test`.
 */
import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";
import { readAwareViteConfig } from "./vite.config";

const configDir = fileURLToPath(new URL("./.storybook", import.meta.url));

export default mergeConfig(
  readAwareViteConfig({ storybook: true }),
  defineConfig({
    test: {
      projects: [
        {
          extends: true,
          // Motion off, as Settings → Appearance can set it: each story is
          // checked in its settled state, not part-way through a fade.
          plugins: [storybookTest({ configDir, initialGlobals: { motion: "reduced" } })],
          test: {
            name: "storybook",
            browser: {
              enabled: true,
              headless: true,
              provider: playwright(),
              instances: [{ browser: "chromium" }],
            },
            setupFiles: ["./.storybook/vitest.setup.ts"],
          },
        },
      ],
    },
  }),
);
