/** Understudy (@ahpx/understudy) for the desktop app: `bun run test:e2e`, `bunx understudy …`. */
import { parseArgs } from "node:util";
import { defineConfig } from "@ahpx/understudy";
import { DEV_IDENTIFIER, launchReadAware, prepare } from "./e2e/readaware";

export default defineConfig({
  devIdentifier: DEV_IDENTIFIER,
  prepare,
  // `understudy launch -- --library book.epub …`
  launch: ({ viewport, args }) => {
    const { values } = parseArgs({ args, options: { library: { type: "string", multiple: true } } });
    return launchReadAware({ viewport, library: values.library, errors: "any" });
  },
  test: { dir: "e2e", scenes: "../../target/e2e-scenes/desktop" },
});
