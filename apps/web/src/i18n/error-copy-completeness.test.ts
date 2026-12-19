import { afterAll, expect, test } from "bun:test";
import * as core from "@read-aware/core";
import { describeErrorCode, describeSyncErrorCode } from "./describe-error";
import { LOCALES } from "./config";
import { initI18n, setLocale } from "./index";

// Every stable error code the app or its native side can throw has copy of its
// own, in every locale. A code without an entry in describe-error's table
// silently falls back to the generic line (library/content-unavailable and
// plugin/object-access-denied each shipped that way), and an entry whose key is
// missing from one catalog shows English there. The codes are read from the
// shared vocabularies (packages/core errors.ts, the Rust CODE_* constants) and
// from every literal code the TypeScript and Rust sources throw.

const ROOT = new URL("../../../../", import.meta.url);

const CODE = String.raw`[a-z0-9-]+\/[a-z0-9-]+`;
const TS_THROWN = new RegExp(String.raw`new AppError\(\s*"(${CODE})"`, "g");
const RS_THROWN = new RegExp(String.raw`CommandError::(?:new|context_coded)\(\s*"(${CODE})"`, "g");
const RS_CONSTANT = /const CODE_\w+: &str = "([^"]+)"/g;

/**
 * Codes that render the generic line or the caller's own fallback, and why.
 * The baseline was taken when this test was added; a code leaves the list when
 * it gains copy, and the test fails while a listed code has copy or is no
 * longer thrown, so the list only shrinks. Add to it only for a code no person
 * reads: one answered to a model, a plugin or an HTTP client.
 */
const WITHOUT_OWN_COPY: Record<string, string> = {
  // The generic line is their copy: a failure nothing classified.
  internal: "unclassified",
  "ipc/unknown": "unclassified",
  // Answered in the local HTTP API's response body to the client that called it.
  "local-api/busy": "local API response",
  "local-api/forbidden": "local API response",
  "local-api/invalid-input": "local API response",
  "local-api/not-found": "local API response",
  "local-api/read-only": "local API response",
  "local-api/timeout": "local API response",
  "local-api/too-large": "local API response",
  "local-api/unauthorized": "local API response",
  // Reader control answered to the agent's tools and plugin calls; reader
  // surfaces word their own failures or swallow a superseded request.
  "reader/invalid-target": "reader control",
  "reader/no-history": "reader control",
  "reader/no-session": "reader control",
  "reader/out-of-scope": "reader control",
  "reader/render-failed": "reader control",
  "reader/stale-location": "reader control",
  "reader/superseded": "reader control",
  "reader/target-not-found": "reader control",
  "reader/timeout": "reader control",
  "reader/unavailable": "reader control",
  // Durable job plans and their port, answered to the agent and plugin jobs.
  "jobs/conflict": "durable jobs",
  "jobs/forbidden": "durable jobs",
  "jobs/interrupted": "durable jobs",
  "jobs/invalid-plan": "durable jobs",
  "jobs/not-found": "durable jobs",
  "jobs/quota-exceeded": "durable jobs",
  "jobs/unavailable": "durable jobs",
  // Book text search arguments, answered to the agent's tools.
  "library/invalid-cursor": "book text search",
  "library/invalid-input": "book text search",
  // The plugin runtime's protocol, answered to the plugin code that called.
  "plugin/busy": "plugin runtime",
  "plugin/cancelled": "plugin runtime",
  "plugin/event-cycle": "plugin runtime",
  "plugin/invalid-cause": "plugin runtime",
  "plugin/invalid-input": "plugin runtime",
  "plugin/not-supported": "plugin runtime",
  "plugin/timeout": "plugin runtime",
  "plugin/unavailable": "plugin runtime",
};

async function scan(base: string, pattern: string, exclude: (path: string) => boolean, read: RegExp[]) {
  const found = new Map<string, string>();
  const glob = new Bun.Glob(pattern);
  for await (const path of glob.scan({ cwd: new URL(base, ROOT).pathname })) {
    if (exclude(path)) continue;
    let source = await Bun.file(new URL(`${base}${path}`, ROOT)).text();
    // In-file Rust test modules assert codes; they do not throw them.
    if (path.endsWith(".rs")) source = source.split("#[cfg(test)]")[0] ?? "";
    for (const regex of read) {
      for (const match of source.matchAll(regex)) {
        const code = match[1];
        if (code && !found.has(code)) found.set(code, `${base}${path}`);
      }
    }
  }
  return found;
}

const isTsTestFile = (path: string) =>
  /\.(test|stories)\.tsx?$/.test(path) || path.includes("/testing/") || path.includes("node_modules/");
const isRsTestFile = (path: string) => path.endsWith("_tests.rs") || path.endsWith("/tests.rs") || path === "tests.rs";

/** Every code with where it was first seen. */
async function stableCodes(): Promise<Map<string, string>> {
  const codes = new Map<string, string>();
  const add = (found: Map<string, string>) => {
    for (const [code, where] of found) if (!codes.has(code)) codes.set(code, where);
  };
  for (const [name, value] of Object.entries(core)) {
    if (name.startsWith("ERR_") && typeof value === "string") codes.set(value, `@read-aware/core ${name}`);
  }
  add(await scan("apps/web/src/", "**/*.{ts,tsx}", isTsTestFile, [TS_THROWN]));
  add(await scan("packages/", "*/src/**/*.{ts,tsx}", isTsTestFile, [TS_THROWN]));
  for (const base of ["crates/", "apps/desktop/src-tauri/src/", "apps/cli/src/"]) {
    add(await scan(base, "**/*.rs", isRsTestFile, [RS_CONSTANT, RS_THROWN]));
  }
  return codes;
}

afterAll(() => setLocale("en"));

test("every stable error code has its own copy in every locale", async () => {
  const codes = await stableCodes();
  // The scan reads both vocabularies and the thrown literals of both sides.
  for (const known of ["library/content-unavailable", "plugin/object-access-denied", "fs/no-space", "internal"]) {
    expect(codes.has(known)).toBe(true);
  }
  await initI18n("en");
  const uncovered: string[] = [];
  for (const locale of LOCALES) {
    await setLocale(locale);
    const catalog: { errors: Record<string, string> } = await Bun.file(
      new URL(`./locales/${locale}/common.json`, import.meta.url),
    ).json();
    const own = new Set(Object.values(catalog.errors));
    for (const [code, where] of codes) {
      if (code in WITHOUT_OWN_COPY) continue;
      const body = describeErrorCode(code)?.body;
      if (body === undefined) uncovered.push(`${code} (${where}) has no entry`);
      // A key missing from this catalog renders the English fallback.
      else if (!own.has(body)) uncovered.push(`${code} has no ${locale} copy`);
      else if (body === catalog.errors.generic) uncovered.push(`${code} renders the generic line`);
      // A transport words some sync failures its own way.
      const transport = describeSyncErrorCode(code, "transport")?.body;
      if (transport !== undefined && transport !== body && !own.has(transport))
        uncovered.push(`${code} has no ${locale} transport copy`);
    }
  }
  expect([...new Set(uncovered)]).toEqual([]);
});

test("the codes listed without copy are still thrown and still without copy", async () => {
  const codes = await stableCodes();
  const stale = Object.keys(WITHOUT_OWN_COPY).filter((code) => !codes.has(code) || describeErrorCode(code) !== null);
  expect(stale).toEqual([]);
});
