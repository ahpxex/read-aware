/** Bundles the page runtime (page/runtime.ts) into one script, once per process. */
import { fileURLToPath } from "node:url";

export interface PageScript {
  source: string;
  version: string;
}

const PLACEHOLDER = "__UNDERSTUDY_RUNTIME_VERSION_PLACEHOLDER__";
let bundled: Promise<PageScript> | undefined;

export function pageScript(): Promise<PageScript> {
  bundled ??= build();
  return bundled;
}

async function build(): Promise<PageScript> {
  const entry = fileURLToPath(new URL("./page/runtime.ts", import.meta.url));
  const result = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "iife",
    minify: true,
    define: { __DRIVER_VERSION__: JSON.stringify(PLACEHOLDER) },
  });
  if (!result.success) {
    throw new AggregateError(result.logs, "Could not bundle the Understudy page runtime");
  }
  const text = await result.outputs[0].text();
  // The version names this exact build, so a page never keeps a stale runtime.
  const version = new Bun.CryptoHasher("sha256").update(text).digest("hex").slice(0, 16);
  return { source: text.replaceAll(PLACEHOLDER, version), version };
}
